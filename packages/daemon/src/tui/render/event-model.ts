type RecordLike = Record<string, unknown>

const SENSITIVE_KEY_RE = /(api[_-]?key|secret|token|password|bearer|private[_-]?key|credential|auth)/i

export interface ToolCallSummary {
  toolName: string
  callId: string | null
  summaryLines: string[]
  metaLines: string[]
  rawArgs: unknown
}

export interface ToolResultSummary {
  toolName: string
  callId: string | null
  statusLine: string | null
  bodyLines: string[]
  metaLines: string[]
  isError: boolean
  rawResult: unknown
}

export interface NormalizedEventBlock {
  type: string
  header: string
  body: string[]
  tone: 'body' | 'dim' | 'err'
  meta?: string[]
}

export function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nestedValue(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

function firstString(value: unknown, paths: readonly (readonly string[])[]): string | null {
  if (!isRecord(value)) return null
  for (const path of paths) {
    const nested = nestedValue(value, path)
    if (typeof nested === 'string' && nested.trim().length > 0) return nested.trim()
  }
  return null
}

function firstValue(value: unknown, paths: readonly (readonly string[])[]): unknown {
  if (!isRecord(value)) return undefined
  for (const path of paths) {
    const nested = nestedValue(value, path)
    if (nested !== undefined) return nested
  }
  return undefined
}

function redact(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    return SENSITIVE_KEY_RE.test(key) ? '<redacted>' : value
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.map((item) => redact(item))
  if (!isRecord(value)) return value
  const out: RecordLike = {}
  for (const [entryKey, entryValue] of Object.entries(value)) {
    out[entryKey] = SENSITIVE_KEY_RE.test(entryKey) ? '<redacted>' : redact(entryValue, entryKey)
  }
  return out
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  try {
    return JSON.stringify(redact(value), null, 2)
  } catch {
    return String(value)
  }
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  return normalized.split('\n')
}

function renderMarkdownishLine(line: string): string {
  return line.replace(/^(\s*)-\s+/, '$1• ')
}

function markdownishLines(text: string): string[] {
  return splitLines(text).map(renderMarkdownishLine)
}

function compactText(text: string, max = 180): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= max) return singleLine
  return `${singleLine.slice(0, Math.max(0, max - 1))}…`
}

function previewLines(value: unknown, maxLines = 6): string[] {
  if (value === undefined) return []
  if (typeof value === 'string') {
    const lines = splitLines(value)
    return lines.length > maxLines ? [...lines.slice(0, maxLines), `… output truncated, ${lines.length} lines total`] : lines
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return [String(value)]
  const lines = safeJson(value).split('\n')
  return lines.length > maxLines ? [...lines.slice(0, maxLines), `… output truncated, ${lines.length} lines total`] : lines
}

function pickCallId(value: unknown): string | null {
  return firstString(value, [
    ['callId'],
    ['toolCallId'],
    ['call_id'],
    ['tool_call_id'],
    ['id'],
    ['call', 'id'],
    ['function', 'id'],
    ['tool_call', 'function', 'id'],
    ['tool_id'],
  ])
}

function pickToolName(value: unknown): string {
  return firstString(value, [
    ['toolName'],
    ['name'],
    ['tool'],
    ['call', 'name'],
    ['function', 'name'],
    ['tool_call', 'function', 'name'],
  ]) ?? 'tool'
}

function pickArgs(value: unknown): unknown {
  return firstValue(value, [
    ['args'],
    ['arguments'],
    ['input'],
    ['params'],
    ['call', 'args'],
    ['function', 'arguments'],
    ['tool_call', 'function', 'arguments'],
  ])
}

function pickResult(value: unknown): unknown {
  return firstValue(value, [
    ['result'],
    ['output'],
    ['content'],
    ['stdout'],
    ['stderr'],
    ['error'],
  ])
}

function summarizeObject(value: unknown): string[] {
  if (!isRecord(value)) return previewLines(value)
  const entries = Object.entries(value)
  const lines: string[] = []
  for (const [key, raw] of entries) {
    if (SENSITIVE_KEY_RE.test(key)) continue
    if (typeof raw === 'string' && raw.trim().length === 0) continue
    if (key === 'stdout' || key === 'stderr' || key === 'content' || key === 'output') continue
    if (key === 'result' || key === 'args' || key === 'arguments' || key === 'input' || key === 'params') continue
    if (key === 'exitCode' || key === 'status' || key === 'durationMs' || key === 'cwd' || key === 'path' || key === 'file' || key === 'filename' || key === 'query' || key === 'pattern' || key === 'command' || key === 'cmd' || key === 'script' || key === 'changes') continue
    lines.push(`${key}: ${compactText(safeJson(raw), 120)}`)
    if (lines.length >= 4) break
  }
  return lines
}

function summarizeArgs(args: unknown): { summaryLines: string[]; metaLines: string[] } {
  if (args === undefined) return { summaryLines: [], metaLines: [] }
  if (typeof args === 'string') {
    const parsed = tryParseJson(args)
    if (parsed !== null) return summarizeArgs(parsed)
    return { summaryLines: [compactText(args)], metaLines: [] }
  }
  const rec = isRecord(args) ? args : null
  const summaryLines: string[] = []
  const metaLines: string[] = []
  const command = pickString(rec, [['command'], ['cmd'], ['script']])
  const cwd = pickString(rec, [['cwd']])
  const path = pickString(rec, [['path'], ['file'], ['filename']])
  const query = pickString(rec, [['query'], ['pattern']])
  const changes = firstValue(rec, [['changes']])
  const input = pickString(rec, [['input'], ['prompt'], ['intent']])

  if (command) summaryLines.push(`$ ${compactText(command, 120)}`)
  if (!command && query) summaryLines.push(`query: "${compactText(query, 120)}"`)
  if (!command && path) summaryLines.push(`path: ${compactText(path, 120)}`)
  if (!command && input) summaryLines.push(`input: ${compactText(input, 120)}`)
  if (changes !== undefined) {
    if (Array.isArray(changes)) summaryLines.push(`changes: ${changes.length} item${changes.length === 1 ? '' : 's'}`)
    else if (typeof changes === 'string') summaryLines.push(`changes: ${compactText(changes, 120)}`)
    else summaryLines.push(`changes: ${compactText(safeJson(changes), 120)}`)
  }
  if (cwd) metaLines.push(`cwd: ${compactText(cwd, 120)}`)
  if (path && command) metaLines.push(`path: ${compactText(path, 120)}`)
  if (path && !command) metaLines.push(`path: ${compactText(path, 120)}`)
  if (query && query !== path) metaLines.push(`query: ${compactText(query, 120)}`)
  if (input && input !== command && input !== query) metaLines.push(`input: ${compactText(input, 120)}`)
  if (summaryLines.length === 0) {
    const objLines = summarizeObject(rec ?? args)
    if (objLines.length > 0) summaryLines.push(...objLines)
    else summaryLines.push(compactText(safeJson(args), 120))
  }
  return { summaryLines, metaLines }
}

function pickString(value: unknown, paths: readonly (readonly string[])[]): string | null {
  return firstString(value, paths)
}

function tryParseJson(text: string): unknown | null {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function summarizeResultValue(result: unknown): { statusLine: string | null; bodyLines: string[]; isError: boolean } {
  const rec = isRecord(result) ? result : null
  const exitCode = typeof rec?.exitCode === 'number'
    ? rec.exitCode
    : typeof firstValue(rec, [['exit_code']]) === 'number'
      ? Number(firstValue(rec, [['exit_code']]))
      : undefined
  const status = pickString(rec, [['status']]) ?? null
  const isError = status === 'error' || status === 'failed' || exitCode === 1 || exitCode === 2 || rec?.error !== undefined
  const stdout = firstValue(rec, [['stdout']])
  const stderr = firstValue(rec, [['stderr']])
  const content = firstValue(rec, [['content']])
  const output = firstValue(rec, [['output']])
  const error = firstValue(rec, [['error']])
  let bodySource: unknown = undefined
  if (stderr !== undefined && String(stderr).trim().length > 0) bodySource = stderr
  else if (stdout !== undefined && String(stdout).trim().length > 0) bodySource = stdout
  else if (content !== undefined) bodySource = content
  else if (output !== undefined) bodySource = output
  else if (error !== undefined) bodySource = error
  else if (rec !== null) bodySource = rec
  else bodySource = result

  const bodyLines = previewLines(bodySource, 8)
  let statusLine: string | null = null
  if (typeof exitCode === 'number') statusLine = `exit ${exitCode}`
  else if (status) statusLine = `status ${status}`
  else if (isError) statusLine = 'error'
  return { statusLine, bodyLines, isError }
}

export function normalizeToolCall(event: unknown): ToolCallSummary {
  const toolName = pickToolName(event)
  const callId = pickCallId(event)
  const args = pickArgs(event)
  const { summaryLines, metaLines } = summarizeArgs(args)
  return { toolName, callId, summaryLines, metaLines, rawArgs: args }
}

export function normalizeToolResult(event: unknown, call?: ToolCallSummary | null): ToolResultSummary {
  const rec = isRecord(event) ? event : null
  const callId = pickCallId(rec ?? event) ?? call?.callId ?? null
  const toolName = call?.toolName ?? pickToolName(rec ?? event)
  const rawResult = pickResult(rec ?? event)
  const { statusLine, bodyLines, isError } = summarizeResultValue(rawResult ?? event)
  const metaLines: string[] = []
  if (callId) metaLines.push(`id: ${callId}`)
  if (typeof firstValue(rec, [['durationMs']]) === 'number') metaLines.push(`duration: ${Number(firstValue(rec, [['durationMs']]))}ms`)
  return { toolName, callId, statusLine, bodyLines, metaLines, isError, rawResult: rawResult ?? event }
}

export function normalizeStreamEvents(events: readonly unknown[]): NormalizedEventBlock[] {
  const callIndex = new Map<string, ToolCallSummary>()
  const blocks: NormalizedEventBlock[] = []

  for (const event of events) {
    const rec = isRecord(event) ? event : {}
    const type = typeof rec.type === 'string' ? rec.type : 'unknown'
    switch (type) {
      case 'subagent_started': {
        const agent = typeof rec.agent === 'string' ? rec.agent : 'unknown'
        const header = `subagent_started · ${agent}${typeof rec.model === 'string' ? ` · ${rec.model}` : ''}`
        const body = [
          `cwd: ${compactText(typeof rec.cwd === 'string' ? rec.cwd : '', 120)}`,
          ...(typeof rec.intent === 'string' && rec.intent.trim().length > 0 ? [`intent: ${compactText(rec.intent, 120)}`] : []),
        ]
        blocks.push({ type, header, body, tone: 'body' })
        break
      }
      case 'agent_init_started':
        blocks.push({ type, header: 'agent_init_started', body: ['waiting for adapter init'], tone: 'dim' })
        break
      case 'agent_init_ok':
        blocks.push({ type, header: 'agent_init_ok', body: ['adapter ready'], tone: 'dim' })
        break
      case 'agent_init_failed':
        blocks.push({ type, header: 'agent_init_failed', body: [typeof rec.reason === 'string' ? rec.reason : 'unknown error'], tone: 'err' })
        break
      case 'thought':
        blocks.push({ type, header: 'thinking', body: splitLines(typeof rec.text === 'string' ? rec.text : ''), tone: 'dim' })
        break
      case 'message': {
        const role = typeof rec.role === 'string' ? rec.role : 'assistant'
        const header = `${role}${typeof rec.adapter === 'string' ? ` · ${rec.adapter}` : ''}${typeof rec.model === 'string' ? ` · ${rec.model}` : ''}`
        blocks.push({ type, header, body: markdownishLines(typeof rec.text === 'string' ? rec.text : ''), tone: 'body' })
        break
      }
      case 'tool_call': {
        const call = normalizeToolCall(rec)
        if (call.callId) callIndex.set(call.callId, call)
        blocks.push({
          type,
          header: `● ${call.toolName}`,
          body: call.summaryLines,
          tone: 'body',
          meta: call.metaLines.length > 0 ? call.metaLines : call.callId ? [`id: ${call.callId}`] : undefined,
        })
        break
      }
      case 'tool_result': {
        const call = typeof pickCallId(rec) === 'string' ? callIndex.get(pickCallId(rec) as string) ?? null : null
        const result = normalizeToolResult(rec, call)
        blocks.push({
          type,
          header: `└ tool result · ${result.toolName}${result.statusLine ? ` · ${result.statusLine}` : ''}`,
          body: result.bodyLines,
          tone: result.isError ? 'err' : 'body',
          meta: result.metaLines.length > 0 ? result.metaLines : undefined,
        })
        break
      }
      case 'usage': {
        const inputTokens = typeof rec.inputTokens === 'number' ? rec.inputTokens : 0
        const outputTokens = typeof rec.outputTokens === 'number' ? rec.outputTokens : 0
        const cachedTokens = typeof rec.cachedTokens === 'number' ? rec.cachedTokens : 0
        const reasoning = typeof rec.reasoningOutputTokens === 'number' ? rec.reasoningOutputTokens : 0
        const parts = [
          `in=${inputTokens}`,
          `out=${outputTokens}`,
          `cached=${cachedTokens}`,
        ]
        if (reasoning > 0) parts.push(`reasoning=${reasoning}`)
        if (typeof rec.costUsd === 'number') parts.push(`cost=$${rec.costUsd.toFixed(4)}`)
        if (typeof rec.durationMs === 'number') parts.push(`duration=${rec.durationMs}ms`)
        if (typeof rec.numTurns === 'number') parts.push(`turns=${rec.numTurns}`)
        if (typeof rec.sessionId === 'string') parts.push(`session=${rec.sessionId}`)
        const total = inputTokens + outputTokens + cachedTokens + reasoning
        parts.push(`total=${total}`)
        blocks.push({ type, header: 'usage', body: parts, tone: 'dim' })
        break
      }
      case 'done':
        blocks.push({ type, header: 'done', body: [typeof rec.summary === 'string' ? rec.summary : 'finished'], tone: 'body' })
        break
      case 'error':
        blocks.push({ type, header: 'error', body: [typeof rec.message === 'string' ? rec.message : 'unknown error'], tone: 'err' })
        break
      case 'user_prompt':
        blocks.push({ type, header: 'user', body: markdownishLines(typeof rec.text === 'string' ? rec.text : '').map((line) => `> ${line}`), tone: 'dim' })
        break
      default:
        blocks.push({ type: 'unknown', header: 'event', body: [compactText(safeJson(event), 180)], tone: 'dim' })
        break
    }
  }

  return blocks
}

export function summarizeToolCallForTranscript(event: unknown): string {
  const call = normalizeToolCall(event)
  const body = [...call.summaryLines, ...call.metaLines]
  return [call.toolName, ...body].filter((line) => line.trim().length > 0).join('\n')
}

export function summarizeToolResultForTranscript(event: unknown, call?: ToolCallSummary | null): string {
  const result = normalizeToolResult(event, call)
  const header = [result.toolName, result.statusLine ? result.statusLine : null].filter((line): line is string => line !== null).join(' · ')
  return [header, ...result.bodyLines, ...result.metaLines].filter((line) => line.trim().length > 0).join('\n')
}
