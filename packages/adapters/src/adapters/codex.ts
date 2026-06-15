/**
 * Codex adapter — wraps @openai/codex-sdk. The SDK spawns the codex Rust
 * binary as a child process and pipes JSONL ThreadEvents over stdio. Auth:
 * ChatGPT-tier subscription via ~/.codex/config.toml OR OPENAI_API_KEY env.
 *
 * Translation surface mirrors what chanakya's existing adapter does:
 *   thread.started     → thought
 *   item.completed:
 *     agent_message    → message
 *     reasoning        → thought
 *     command_execution→ tool_call (name='bash') + tool_result
 *     file_change      → tool_call (name='file_change') + tool_result
 *     mcp_tool_call    → tool_call (name='<server>.<tool>') + tool_result
 *     web_search       → tool_call (name='web_search') + tool_result
 *     todo_list        → tool_call (name='todo_list') + tool_result
 *     error            → error
 *   turn.completed     → usage
 *   turn.failed        → error
 *   error              → error
 */

import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentEvent,
} from '../adapter.js'
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'

// ---------------------------------------------------------------------------
// Session state — accumulated across all turns within one start() call.
// ---------------------------------------------------------------------------
export interface CodexSessionState {
  /** thread_id from thread.started, undefined if that event never arrived. */
  sessionId: string | undefined
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningOutputTokens: number
  numTurns: number
  startMs: number
  /** Idempotency guard — prevents double-emission across multiple terminal paths. */
  sessionUsageEmitted: boolean
}

/**
 * Build the session-level aggregate usage event.
 * Mirrors buildSessionUsageFromResult (claude.ts) / buildSessionUsage (opencode.ts).
 * Exported for unit tests (D3-D9).
 */
export function buildCodexSessionUsage(
  session: CodexSessionState,
  model: string | undefined,
): Extract<AgentEvent, { type: 'usage' }> {
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens:               session.inputTokens,
    outputTokens:              session.outputTokens,
    cachedTokens:              session.cachedTokens,
    cacheCreationInputTokens:  0,    // Codex SDK does not expose
    ephemeral5mInputTokens:    0,    // Codex SDK does not expose
    ephemeral1hInputTokens:    0,    // Codex SDK does not expose
    reasoningOutputTokens:     session.reasoningOutputTokens,
    model,
    sessionId:                 session.sessionId || undefined,
    costUsd:                   0,    // Codex SDK does not expose pricing
    durationMs:                Date.now() - session.startMs,
    // `numTurns` in Codex adapter reflects the number of `turn.completed` events,
    // which corresponds to agent turns, not tool invocations.
    numTurns:                  session.numTurns,
    serviceTier:               'codex',
    messageId:                 undefined,
    stopReason:                undefined,
    speed:                     undefined,
    serverToolUse:             undefined,
    durationApiMs:             undefined,
  }
}

// ---------------------------------------------------------------------------
// Error classification (Finding L109-117, L148-154)
// Mirrors classifyClaudeError / classifyOpencodeError in respective adapters.
// ---------------------------------------------------------------------------
export function classifyCodexError(err: unknown): Extract<AgentEvent, { type: 'error' }> {
  // B3: accept Error, plain object (`{message, status?}` from stream events),
  // or anything else. Without the object branch, `String({message:'x'})`
  // returned `'[object Object]'` and the heuristics below couldn't fire.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyErr = err as any
  const message =
    err instanceof Error
      ? err.message
      : (typeof err === 'object' && err !== null && typeof anyErr.message === 'string')
        ? anyErr.message
        : String(err)
  const lower = message.toLowerCase()
  const status = typeof anyErr?.status === 'number' ? anyErr.status : null

  if (status === 401 || status === 403 || lower.includes('unauthorized') || lower.includes('authentication')) {
    return { type: 'error', kind: 'auth', message, retryable: false }
  }
  if (
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('rate-limit') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted')
  ) {
    return { type: 'error', kind: 'rate_limit', message, retryable: true, retryAfterMs: 60_000 }
  }
  if (typeof status === 'number' && status >= 500) {
    return { type: 'error', kind: 'transient', message, retryable: true }
  }
  return { type: 'error', kind: 'unknown', message, retryable: false }
}

/** Maximum allowed byte length for an intent string (256 KiB). */
const MAX_INTENT_LENGTH = 262_144

const DEFAULT_MODELS = [
  'gpt-5.5',
  'gpt-5.4',
  'gpt-5',
  'gpt-4.1',
  'gpt-4o',
  'o3',
] as const

// Persona instruction prefixes for codex headless execution.
// Codex cannot select persona in headless mode, so persona/context/skills
// are prepended to intent as a prefix block.
const CODEX_PERSONA_PREFIX: Record<SubagentPersona, string> = {
  explorer: 'You are a cnk explorer subagent: read-heavy codebase mapping. Investigate with Read/Glob/Grep/Bash. Do not edit files. Return a concise summary.',
  reviewer: 'You are a cnk reviewer subagent: read-only critique. Do not edit files. Return findings with file:line references, then residual risks.',
  planner: 'You are a cnk planner subagent: produce a step-by-step plan. Do not edit files.',
  worker: 'You are a cnk worker dispatched to complete one specific task. Investigate with Read/Glob/Grep/Bash. Modify with Edit/Write. Output exactly what is asked for — no extra prose, no summaries.',
  custom: '', // custom uses personaPrompt instead
}

/**
 * Build instruction prefix for codex headless execution.
 * Codex cannot select persona via SDK options, so persona/context/skills
 * are prepended to intent. Returns '' when no spec (back-compat: intent unchanged).
 */
export function buildCodexPersonaPrefix(spec: SubagentSpec | undefined): string {
  if (!spec) return ''

  const lines: string[] = []

  // 1. Persona instruction
  // When persona='custom' without personaPrompt, intentionally add no persona text (silent no-op).
  // Test covers this case in codex-spec.test.ts.
  if (spec.persona === 'custom' && spec.personaPrompt) {
    lines.push(spec.personaPrompt)
  } else if (spec.persona && spec.persona !== 'custom' && spec.persona in CODEX_PERSONA_PREFIX) {
    lines.push(CODEX_PERSONA_PREFIX[spec.persona])
  } else if (spec.personaPrompt) {
    lines.push(spec.personaPrompt)
  }

  // 2. Project context (AGENTS.md or CLAUDE.md excerpt)
  if (spec.projectContext?.contractText) {
    lines.push('')
    lines.push('## Project Context')
    lines.push(spec.projectContext.contractText)
  }

  // 3. Preloaded skills
  if (spec.skills?.preload && spec.skills.preload.length > 0) {
    lines.push('')
    lines.push(`Preloaded skills: ${spec.skills.preload.join(', ')}`)
  }

  return lines.join('\n')
}

/**
 * Pure fidelity report for the codex adapter. Codex runs in headless mode
 * (persona/context/skills prepended to intent), so persona fidelity is
 * 'reproduced' not 'native'. Cost knobs ephemeral/maxConcurrency/maxDepth
 * are SDK-0.128-unsupported and always false/undefined.
 */
export function buildCodexAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const preload = spec?.skills?.preload ?? []
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const confMode = spec?.confinement?.mode ?? 'workspace-write'
  const unsupported: string[] = []

  // Cost knobs are codex SDK-unsupported in version 0.128.
  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')
  if (spec?.costBudget?.maxTurns !== undefined) unsupported.push('costBudget.maxTurns')

  // ceiling: start at 0.85 (reproduced fidelity), subtract 0.1 per unsupported dimension.
  const ceiling = Math.max(0, 0.85 - unsupported.length * 0.1)

  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'reproduced' },
    projectContext: {
      method: hasContext ? 'prompt-prepend' : 'none',
      globalMemorySuppressed: spec?.projectContext?.loadGlobalUserMemory === false,
    },
    skills: { preloaded: preload, method: 'config-enable' },
    confinement: {
      mode: confMode,
      enforcedBy: confMode === 'unconfined' ? 'none' : 'os-sandbox',
    },
    costBudget: {
      model: spec?.costBudget?.model,
      effort: spec?.costBudget?.effort,
      ephemeral: false,
    },
    ceiling,
    unsupported,
  }
}

export interface CodexAdapterOptions {
  apiKey?: string
  baseUrl?: string
  codexPathOverride?: string
  /** Sandbox mode forwarded to the codex binary. Default: workspace-write. */
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Approval policy. Default: never (full automation). */
  approvalPolicy?: 'never' | 'on-request' | 'on-failure' | 'untrusted'
  /** When true, codex skips the git-repo check on startup. Default: false. */
  skipGitRepoCheck?: boolean
}

/**
 * Map SubagentSpec confinement.mode → Codex sandboxMode.
 * undefined → undefined (caller falls back to opts/default).
 */
function mapConfinementMode(
  mode: 'read-only' | 'workspace-write' | 'unconfined' | undefined,
): 'read-only' | 'workspace-write' | 'danger-full-access' | undefined {
  if (mode === undefined) return undefined
  if (mode === 'read-only') return 'read-only'
  if (mode === 'unconfined') return 'danger-full-access'
  return 'workspace-write'
}

/**
 * Map SubagentSpec costBudget.effort → Codex modelReasoningEffort.
 * 'max' maps to 'xhigh'; all other values pass through unchanged.
 * undefined → undefined.
 */
function mapEffort(
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined,
): 'low' | 'medium' | 'high' | 'xhigh' | undefined {
  if (effort === undefined) return undefined
  if (effort === 'max') return 'xhigh'
  return effort
}

/**
 * Build the options passed to codex.startThread(). Extracted for unit tests.
 * Default values mirror the previous hardcoded posture (no regression).
 * When spec is provided, confinement/cost settings override opts defaults.
 */
export function buildCodexStartOptions(
  opts: CodexAdapterOptions = {},
  spec?: SubagentSpec,
): {
  sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access'
  approvalPolicy: 'never' | 'on-request' | 'on-failure' | 'untrusted'
  skipGitRepoCheck: boolean
  model?: string
  modelReasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh'
  additionalDirectories?: string[]
  networkAccessEnabled?: boolean
} {
  const sandboxMode =
    mapConfinementMode(spec?.confinement?.mode) ??
    opts.sandboxMode ??
    'workspace-write'

  const mappedEffort = mapEffort(spec?.costBudget?.effort)

  return {
    sandboxMode,
    approvalPolicy: opts.approvalPolicy ?? 'never',
    skipGitRepoCheck: opts.skipGitRepoCheck ?? false,
    ...(spec?.costBudget?.model !== undefined && { model: spec.costBudget.model }),
    ...(mappedEffort !== undefined && {
      modelReasoningEffort: mappedEffort,
    }),
    ...(spec?.confinement?.writableRoots !== undefined && {
      additionalDirectories: spec.confinement.writableRoots,
    }),
    ...(spec?.confinement?.network !== undefined && {
      networkAccessEnabled: spec.confinement.network,
    }),
  }
}

export class CodexAgentAdapter implements AgentAdapter {
  readonly name = 'codex' as const

  private _abort: AbortController | null = null

  /**
   * Injection seam for tests. If set, replaces the real `import('@openai/codex-sdk')` call.
   * Tests assign a fake SDK factory here; production leaves this null.
   * Mirrors AntigravityAgentAdapter._loadAgModules pattern.
   */
  _loadCodex: (() => Promise<{ Codex: new (opts: Record<string, unknown>) => {
    startThread: (opts: Record<string, unknown>) => {
      runStreamed: (input: string, opts: { signal: AbortSignal }) => Promise<{ events: AsyncGenerator<unknown> }>
    }
  } }>) | null = null

  constructor(private readonly _options: CodexAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    // B2: parity with claude/opencode — pre-check already-aborted signal so a
    // pre-cancelled caller surfaces as `cancelled` immediately rather than
    // racing the first SDK call. Listener still installed for post-start aborts.
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', () => ac.abort(), { once: true })
    }

    yield { type: 'agent_init_started' }

    // Finding L109 🔴: validate intent before any SDK call (trust boundary).
    // Reject empty/whitespace and oversized strings to prevent injection into
    // the codex CLI/SDK via untrusted LLM-supplied intent.
    const intentTrimmed = args.intent?.trim() ?? ''
    if (!intentTrimmed) {
      yield { type: 'error', kind: 'unknown', message: 'intent must be a non-empty string', retryable: false }
      return
    }
    if (args.intent.length > MAX_INTENT_LENGTH) {
      yield { type: 'error', kind: 'unknown', message: `intent exceeds maximum length of ${MAX_INTENT_LENGTH} bytes`, retryable: false }
      return
    }

    // §4.2 session state — accumulated across all turns within this start() call.
    const session: CodexSessionState = {
      sessionId: undefined,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningOutputTokens: 0,
      numTurns: 0,
      startMs: Date.now(),
      sessionUsageEmitted: false,
    }
    let usageModel = args.model ?? DEFAULT_MODELS[0]

    // Helper: emit session-level usage event if not already emitted and a
    // thread was started (§7 empty-session edge: suppress if thread.started never arrived).
    // Idempotency guard (§4.3) prevents double-emit across multiple terminal paths.
    function* emitSessionUsage(): Generator<AgentEvent> {
      if (session.sessionUsageEmitted) return
      if (session.sessionId === undefined) return // no thread.started ever arrived
      session.sessionUsageEmitted = true
      // Codex SDK does NOT expose the effective model. Rust internal
      // SessionConfiguredEvent has model+model_provider_id+service_tier
      // (codex-rs/protocol/src/protocol.rs:3406-3450+) but the JSONL exec
      // layer strips all but thread_id (event_processor_with_jsonl_output.rs
      // :393-398). Until that's fixed upstream, echo the effective requested
      // model with a fallback to the first DEFAULT_MODELS entry so usage.model
      // is never null.
      // Mirror of claude.ts:61 `args.model || 'claude-sonnet-4-6'` pattern.
      yield buildCodexSessionUsage(session, usageModel)
    }

    let codexThread: { runStreamed: (input: string, opts: { signal: AbortSignal }) => Promise<{ events: AsyncGenerator<unknown> }> }
    try {
      const sdk = this._loadCodex
        ? await this._loadCodex()
        : await import('@openai/codex-sdk')
      const codex = new sdk.Codex({
        apiKey: this._options.apiKey ?? process.env.OPENAI_API_KEY,
        baseUrl: this._options.baseUrl,
        codexPathOverride: this._options.codexPathOverride,
      })
      const startOpts = buildCodexStartOptions(this._options, args.spec)
      const threadModel = startOpts.model ?? args.model
      usageModel = threadModel ?? DEFAULT_MODELS[0]
      codexThread = codex.startThread({
        model: threadModel,
        workingDirectory: args.cwd,
        skipGitRepoCheck: startOpts.skipGitRepoCheck,
        sandboxMode: startOpts.sandboxMode,
        approvalPolicy: startOpts.approvalPolicy,
        ...(startOpts.modelReasoningEffort ? { modelReasoningEffort: startOpts.modelReasoningEffort } : {}),
        ...(startOpts.additionalDirectories ? { additionalDirectories: startOpts.additionalDirectories } : {}),
        ...(startOpts.networkAccessEnabled !== undefined ? { networkAccessEnabled: startOpts.networkAccessEnabled } : {}),
      }) as unknown as typeof codexThread
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    const personaPrefix = buildCodexPersonaPrefix(args.spec)
    const effectiveIntent = personaPrefix ? `${personaPrefix}\n\n${args.intent}` : args.intent

    let stream: { events: AsyncGenerator<unknown> }
    try {
      stream = await codexThread.runStreamed(effectiveIntent, { signal: ac.signal })
    } catch (err: unknown) {
      // Finding L109-117: classify instead of always emitting kind:'unknown'
      yield classifyCodexError(err)
      return
    }

    // Track the last agent_message text so the synthesized terminal `done`
    // event carries the model's actual response as its summary. Without this,
    // CE envelope `data.summary` is always '' for codex and orchestrator
    // callers using `cnk run --format summary` get no answer.
    let lastAssistantText = ''
    try {
      for await (const evt of stream.events) {
        // §4.2 accumulate raw session state BEFORE translating (translator is pure).
        // §4.4 trust-boundary: validate thread_id type before assignment.
        const raw = evt && typeof evt === 'object' ? (evt as Record<string, unknown>) : null
        if (raw?.type === 'thread.started') {
          const tid = raw.thread_id
          if (typeof tid === 'string' && tid) session.sessionId = tid
        }
        if (raw?.type === 'turn.completed') {
          const u = (raw.usage as Record<string, unknown> | undefined) ?? {}
          session.numTurns++
          session.inputTokens           += Number(u.input_tokens ?? 0)
          session.outputTokens          += Number(u.output_tokens ?? 0)
          session.cachedTokens          += Number(u.cached_input_tokens ?? 0)
          session.reasoningOutputTokens += Number(u.reasoning_output_tokens ?? 0)
        }
        if (raw?.type === 'item.completed') {
          const item = (raw.item as Record<string, unknown> | undefined) ?? {}
          if (item.type === 'agent_message' && typeof item.text === 'string') {
            lastAssistantText = item.text
          }
        }

        const out = translateThreadEvent(evt)
        const events = out ? (Array.isArray(out) ? out : [out]) : []
        // fix-list codex.ts:122 (CRIT, seen 4×): the abort path must NOT
        // drop a turn.completed (usage) event already pulled from the
        // stream. Yield any usage events first so per-turn cost telemetry
        // survives cancellation; then surface cancelled-error and exit.
        // §4.3 path 5: emit session-level usage AFTER per-turn flush.
        if (ac.signal.aborted) {
          for (const e of events) {
            if (e.type === 'usage') yield e
          }
          yield* emitSessionUsage()
          yield {
            type: 'error',
            kind: 'unknown',
            message: 'cancelled',
            retryable: false,
          }
          return
        }
        for (const e of events) {
          // §4.3 path 2: emit session-level usage before any terminal event
          // produced by translateThreadEvent. translateThreadEvent never emits
          // 'done' — only 'error' (from turn.failed / item error / top-level error).
          if (e.type === 'error') {
            yield* emitSessionUsage()
            yield e
            return
          }
          yield e
        }
      }
      // Stream ended without explicit terminal.
      // Finding L147: if abort was signalled, emit cancelled-error not done —
      // done after abort = misclassification that hides the cancellation.
      // §4.3 path 3: emit session-level usage before cancelled-error.
      if (ac.signal.aborted) {
        yield* emitSessionUsage()
        yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
      } else {
        // §4.3 path 1: emit session-level usage before synthesized done.
        yield* emitSessionUsage()
        // Synthesize done so subagent-store sees a terminal event and
        // tail.terminalReached flips. Summary = last agent_message text so
        // `cnk run --format summary` surfaces the model's actual reply.
        yield { type: 'done', summary: lastAssistantText }
      }
    } catch (err: unknown) {
      // §4.3 path 4: emit session-level usage before classifyCodexError terminal.
      // Finding L148-154: classify instead of always emitting kind:'unknown'
      yield* emitSessionUsage()
      yield classifyCodexError(err)
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }

  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildCodexAppliedSpec(spec)
  }
}

/**
 * Generate a stable fallback id when an item lacks one. Uses a simple
 * djb2-style hash over the JSON-serialised item fields.
 */
function stableId(item: Record<string, unknown>): string {
  const str = JSON.stringify(item)
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0
  }
  return `item-${Math.abs(hash).toString(16)}`
}

/**
 * Translate one Codex ThreadEvent into one or two AgentEvents (or null to
 * drop). Each item.completed tool subtype emits a paired tool_call +
 * tool_result so downstream consumers can correlate call → result.
 * Exported for unit tests.
 */
export function translateThreadEvent(evt: unknown): AgentEvent | AgentEvent[] | null {
  if (!evt || typeof evt !== 'object') return null
  const e = evt as Record<string, unknown>

  switch (e.type) {
    case 'thread.started':
      return { type: 'thought', text: `[thread ${String(e.thread_id ?? '')}]` }

    case 'item.completed': {
      const item = (e.item as Record<string, unknown> | undefined) ?? {}
      switch (item.type) {
        case 'agent_message':
          return { type: 'message', text: String(item.text ?? '') }
        case 'reasoning':
          return { type: 'thought', text: String(item.text ?? '') }

        case 'command_execution': {
          const callId = String(item.id ?? stableId(item))
          const exitCode = typeof item.exit_code === 'number' ? item.exit_code : 0
          const toolCall: AgentEvent = {
            type: 'tool_call',
            name: 'bash',
            args: {
              command: item.command,
              exit_code: item.exit_code,
              status: item.status,
            },
            callId,
          }
          const resultPayload: Record<string, unknown> = {
            exit_code: item.exit_code,
            output: item.output,
          }
          if (item.stderr !== undefined) resultPayload.stderr = item.stderr
          const toolResult: AgentEvent = {
            type: 'tool_result',
            callId,
            result: resultPayload,
            isError: exitCode !== 0,
          }
          return [toolCall, toolResult]
        }

        case 'file_change': {
          const callId = String(item.id ?? stableId(item))
          const status = String(item.status ?? '')
          const toolCall: AgentEvent = {
            type: 'tool_call',
            name: 'file_change',
            args: { changes: item.changes ?? [], status },
            callId,
          }
          const toolResult: AgentEvent = {
            type: 'tool_result',
            callId,
            result: {
              status,
              files: item.changes ?? [],
            },
            isError: status === 'failed',
          }
          return [toolCall, toolResult]
        }

        case 'mcp_tool_call': {
          const callId = String(item.id ?? stableId(item))
          const toolCall: AgentEvent = {
            type: 'tool_call',
            name: `${String(item.server ?? '')}.${String(item.tool ?? '')}`,
            args: (item.arguments as Record<string, unknown>) ?? {},
            callId,
          }
          const toolResult: AgentEvent = {
            type: 'tool_result',
            callId,
            result: item.result !== null && typeof item.result === 'object'
              ? (item.result as Record<string, unknown>)
              : { value: item.result },
            isError: item.is_error === true,
          }
          return [toolCall, toolResult]
        }

        case 'web_search': {
          const callId = String(item.id ?? stableId(item))
          const toolCall: AgentEvent = {
            type: 'tool_call',
            name: 'web_search',
            args: { query: item.query },
            callId,
          }
          const toolResult: AgentEvent = {
            type: 'tool_result',
            callId,
            result: {
              url: item.url,
              title: item.title,
              snippet: item.snippet,
            },
            isError: false,
          }
          return [toolCall, toolResult]
        }

        case 'todo_list': {
          const callId = String(item.id ?? stableId(item))
          const toolCall: AgentEvent = {
            type: 'tool_call',
            name: 'todo_list',
            args: { items: item.items ?? [] },
            callId,
          }
          const toolResult: AgentEvent = {
            type: 'tool_result',
            callId,
            result: {
              todos: item.items ?? [],
            },
            isError: false,
          }
          return [toolCall, toolResult]
        }

        case 'error':
          // B3: classify so transient/rate_limit/auth status hints from the
          // SDK survive into the AgentEvent (parity with `catch (err)` path
          // at runStreamed). Item carries `message` plus optional status.
          return classifyCodexError(item)

        default:
          return null
      }
    }

    case 'turn.completed': {
      // §4.1: forward all 4 SDK Usage fields; no sessionLevel on per-turn events.
      const usage = (e.usage as Record<string, unknown> | undefined) ?? {}
      return {
        type: 'usage',
        inputTokens:            Number(usage.input_tokens ?? 0),
        outputTokens:           Number(usage.output_tokens ?? 0),
        cachedTokens:           Number(usage.cached_input_tokens ?? 0),
        reasoningOutputTokens:  Number(usage.reasoning_output_tokens ?? 0),
      }
    }

    case 'turn.failed': {
      // B3: route through classifyCodexError so transient (5xx), rate_limit
      // (429), and auth (401/403) statuses get retryable=true classification
      // instead of always landing in unknown/non-retryable.
      const errorObj = (e.error as Record<string, unknown> | undefined) ?? {}
      return classifyCodexError(errorObj)
    }

    case 'error':
      // B3: same — top-level `error` events from the SDK stream get the same
      // classification as thrown errors caught around runStreamed.
      return classifyCodexError(e)

    default:
      return null
  }
}
