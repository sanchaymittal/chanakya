/**
 * eventToSpan.ts
 * Pure functions that map chanakya JSONL events → OTel span data.
 *
 * OpenInference span kinds (per https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md):
 *   AGENT  — top-level run
 *   CHAIN  — task within a run (task_id level)
 *   TOOL   — individual tool call
 */

export interface ChanakayaEvent {
  runId: string
  taskId?: string
  type: string
  payload: Record<string, unknown>
  ts: string
}

export interface TokenCounts {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface SpanData {
  /** Trace-level ID (same for all spans in one run) */
  traceId: string
  /** Unique span ID */
  spanId: string
  /** Parent span ID — undefined for root span */
  parentSpanId?: string
  /** Human-readable span name */
  name: string
  /** ISO start timestamp */
  startTime: string
  /** ISO end timestamp — undefined for incomplete spans */
  endTime?: string
  /** OTel/OpenInference attributes */
  attributes: Record<string, string | number | boolean>
  /** Child spans */
  children: SpanData[]
  /** Span events (status transitions etc.) */
  events: Array<{ name: string; ts: string; attributes?: Record<string, string> }>
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function makeId(seed: string): string {
  // Deterministic pseudo-id from a seed — avoids random crypto import for pure fn
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i)
    hash = (hash << 5) - hash + c
    hash |= 0
  }
  return Math.abs(hash).toString(16).padStart(16, '0')
}

// ---------------------------------------------------------------------------
// Main mapper
// ---------------------------------------------------------------------------

/**
 * Convert a list of chanakya JSONL events (all from one run) into an OTel
 * span tree anchored at a root AGENT span.
 *
 * Span hierarchy:
 *   - Root AGENT span:  one per runId
 *   - Child CHAIN span: one per taskId (agent_started → task_complete/task_failed)
 *   - Grandchild TOOL: one per (taskId, tool) pair from tool_call/tool_result
 *
 * Token counts come from the optional `tokens` parameter (provided by the
 * caller who reads Gemini/Claude adapters — no duplicate parsing here).
 */
export function buildRunSpan(
  runId: string,
  events: ChanakayaEvent[],
  tokens?: TokenCounts,
  modelName?: string
): SpanData {
  const traceId = makeId(`trace:${runId}`)
  const rootSpanId = makeId(`span:root:${runId}`)

  // Sort events chronologically
  const sorted = [...events].sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())

  // Root span timing
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  const runCreated = sorted.find(e => e.type === 'run:created')

  // intent / output from first run:created event
  const intent = (runCreated?.payload?.intent as string | undefined) ?? ''
  const completedEvent = sorted.find(e => e.type === 'task_complete')
  const runCompleteEvent = sorted.find(e => e.type === 'run_complete')
  const summary = (completedEvent?.payload?.summary as string | undefined) ?? ''

  const rootAttributes: Record<string, string | number | boolean> = {
    'openinference.span.kind': 'AGENT',
    'session.id': runId,
  }

  if (intent) rootAttributes['input.value'] = intent
  if (summary) rootAttributes['output.value'] = summary
  if (modelName) rootAttributes['llm.model_name'] = modelName

  // Attach agent name as user.id on root span if available from agent_started events
  const agentStartedEvent = sorted.find(e => e.type === 'agent_started')
  const agentName = agentStartedEvent?.payload?.agent as string | undefined
  if (agentName) rootAttributes['user.id'] = agentName

  if (tokens) {
    rootAttributes['llm.token_count.prompt'] = tokens.promptTokens
    rootAttributes['llm.token_count.completion'] = tokens.completionTokens
    rootAttributes['llm.token_count.total'] = tokens.totalTokens
  }

  // Collect state:* events as span events on the root
  const spanEvents = sorted
    .filter(e => e.type.startsWith('state:'))
    .map(e => ({
      name: e.type,
      ts: e.ts,
      attributes: {} as Record<string, string>,
    }))

  // Group non-state events by taskId → build CHAIN children
  const taskMap = new Map<string, ChanakayaEvent[]>()
  for (const ev of sorted) {
    if (!ev.taskId || ev.type.startsWith('state:') || ev.type === 'run:created') continue
    const existing = taskMap.get(ev.taskId) ?? []
    existing.push(ev)
    taskMap.set(ev.taskId, existing)
  }

  const childSpans: SpanData[] = []
  for (const [taskId, taskEvents] of taskMap.entries()) {
    const child = buildTaskSpan(traceId, rootSpanId, runId, taskId, taskEvents)
    childSpans.push(child)
  }

  return {
    traceId,
    spanId: rootSpanId,
    name: `run:${runId.slice(0, 8)}`,
    startTime: first ? first.ts : new Date().toISOString(),
    endTime: (runCompleteEvent ?? last)?.ts,
    attributes: rootAttributes,
    events: spanEvents,
    children: childSpans,
  }
}

/**
 * Build a CHAIN span (task-level) with TOOL grandchildren.
 */
function buildTaskSpan(
  traceId: string,
  parentSpanId: string,
  runId: string,
  taskId: string,
  events: ChanakayaEvent[]
): SpanData {
  const spanId = makeId(`span:task:${runId}:${taskId}`)
  const sorted = [...events].sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())

  const agentStarted = sorted.find(e => e.type === 'agent_started')
  const completed = sorted.find(e => e.type === 'task_complete')
  const failed = sorted.find(e => e.type === 'task_failed')
  const terminal = completed ?? failed ?? sorted[sorted.length - 1]

  const agentName = (agentStarted?.payload?.agent as string | undefined) ?? 'unknown'
  const summary = (completed?.payload?.summary as string | undefined)
    ?? (failed?.payload?.reason as string | undefined)
    ?? ''

  const attrs: Record<string, string | number | boolean> = {
    'openinference.span.kind': 'CHAIN',
    'user.id': agentName,
    'session.id': runId,
  }
  if (summary) attrs['output.value'] = summary

  // Build TOOL grandchildren by pairing tool_call → tool_result
  const toolChildren: SpanData[] = []
  const callEvents = sorted.filter(e => e.type === 'tool_call')
  for (const callEv of callEvents) {
    const toolName = callEv.payload?.tool as string | undefined
    if (!toolName) continue
    // Match closest following tool_result with same tool name
    const resultEv = sorted.find(
      e =>
        e.type === 'tool_result' &&
        (e.payload?.tool as string | undefined) === toolName &&
        new Date(e.ts).getTime() >= new Date(callEv.ts).getTime()
    )
    toolChildren.push(buildToolSpan(traceId, spanId, runId, taskId, callEv, resultEv))
  }

  return {
    traceId,
    spanId,
    parentSpanId,
    name: `task:${taskId.slice(0, 8)}`,
    startTime: sorted[0].ts,
    endTime: terminal?.ts,
    attributes: attrs,
    events: [],
    children: toolChildren,
  }
}

/**
 * Build a TOOL span from a tool_call event and an optional paired tool_result.
 */
function buildToolSpan(
  traceId: string,
  parentSpanId: string,
  runId: string,
  taskId: string,
  callEv: ChanakayaEvent,
  resultEv: ChanakayaEvent | undefined
): SpanData {
  const toolName = callEv.payload?.tool as string | undefined ?? 'unknown'
  const spanId = makeId(`span:tool:${runId}:${taskId}:${toolName}:${callEv.ts}`)

  const inputVal = callEv.payload?.input !== undefined
    ? JSON.stringify(callEv.payload.input)
    : undefined
  const outputVal = resultEv?.payload?.output !== undefined
    ? String(resultEv.payload.output)
    : resultEv?.payload?.error !== undefined
      ? `error: ${String(resultEv.payload.error)}`
      : undefined

  const attrs: Record<string, string | number | boolean> = {
    'openinference.span.kind': 'TOOL',
    'tool.name': toolName,
    'session.id': runId,
  }
  if (inputVal) attrs['input.value'] = inputVal
  if (outputVal) attrs['output.value'] = outputVal

  return {
    traceId,
    spanId,
    parentSpanId,
    name: `tool:${toolName}`,
    startTime: callEv.ts,
    endTime: resultEv?.ts,
    attributes: attrs,
    events: [],
    children: [],
  }
}
