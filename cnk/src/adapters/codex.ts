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

// ---------------------------------------------------------------------------
// Error classification (Finding L109-117, L148-154)
// Mirrors classifyClaudeError / classifyOpencodeError in respective adapters.
// ---------------------------------------------------------------------------
export function classifyCodexError(err: unknown): Extract<AgentEvent, { type: 'error' }> {
  const message = err instanceof Error ? err.message : String(err)
  const lower = message.toLowerCase()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const status = typeof (err as any)?.status === 'number' ? (err as any).status : null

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
  'gpt-5.4',
  'gpt-5',
  'gpt-4.1',
  'gpt-4o',
  'o3',
] as const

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
 * Build the options passed to codex.startThread(). Extracted for unit tests.
 * Default values mirror the previous hardcoded posture (no regression).
 */
export function buildCodexStartOptions(opts: CodexAdapterOptions = {}): {
  sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access'
  approvalPolicy: 'never' | 'on-request' | 'on-failure' | 'untrusted'
  skipGitRepoCheck: boolean
} {
  return {
    sandboxMode: opts.sandboxMode ?? 'workspace-write',
    approvalPolicy: opts.approvalPolicy ?? 'never',
    skipGitRepoCheck: opts.skipGitRepoCheck ?? false,
  }
}

export class CodexAgentAdapter implements AgentAdapter {
  readonly name = 'codex' as const

  private _abort: AbortController | null = null

  constructor(private readonly _options: CodexAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    args.signal?.addEventListener('abort', () => ac.abort(), { once: true })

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

    let codexThread: { runStreamed: (input: string, opts: { signal: AbortSignal }) => Promise<{ events: AsyncGenerator<unknown> }> }
    try {
      const sdk = await import('@openai/codex-sdk')
      const codex = new sdk.Codex({
        apiKey: this._options.apiKey ?? process.env.OPENAI_API_KEY,
        baseUrl: this._options.baseUrl,
        codexPathOverride: this._options.codexPathOverride,
      })
      const startOpts = buildCodexStartOptions(this._options)
      codexThread = codex.startThread({
        model: args.model,
        workingDirectory: args.cwd,
        skipGitRepoCheck: startOpts.skipGitRepoCheck,
        sandboxMode: startOpts.sandboxMode,
        approvalPolicy: startOpts.approvalPolicy,
      }) as unknown as typeof codexThread
      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    let stream: { events: AsyncGenerator<unknown> }
    try {
      stream = await codexThread.runStreamed(args.intent, { signal: ac.signal })
    } catch (err: unknown) {
      // Finding L109-117: classify instead of always emitting kind:'unknown'
      yield classifyCodexError(err)
      return
    }

    try {
      for await (const evt of stream.events) {
        const out = translateThreadEvent(evt)
        const events = out ? (Array.isArray(out) ? out : [out]) : []
        // fix-list codex.ts:122 (CRIT, seen 4×): the abort path must NOT
        // drop a turn.completed (usage) event already pulled from the
        // stream. Yield any usage events first so per-turn cost telemetry
        // survives cancellation; then surface cancelled-error and exit.
        if (ac.signal.aborted) {
          for (const e of events) {
            if (e.type === 'usage') yield e
          }
          yield {
            type: 'error',
            kind: 'unknown',
            message: 'cancelled',
            retryable: false,
          }
          return
        }
        for (const e of events) {
          yield e
          if (e.type === 'done' || e.type === 'error') return
        }
      }
      // Stream ended without explicit terminal.
      // Finding L147: if abort was signalled, emit cancelled-error not done —
      // done after abort = misclassification that hides the cancellation.
      if (ac.signal.aborted) {
        yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
      } else {
        // Synthesize done so subagent-store sees a terminal event and
        // tail.terminalReached flips.
        yield { type: 'done', summary: '' }
      }
    } catch (err: unknown) {
      // Finding L148-154: classify instead of always emitting kind:'unknown'
      yield classifyCodexError(err)
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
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
          return {
            type: 'error',
            kind: 'unknown',
            message: String(item.message ?? ''),
            retryable: false,
          }

        default:
          return null
      }
    }

    case 'turn.completed': {
      const usage = (e.usage as Record<string, unknown> | undefined) ?? {}
      return {
        type: 'usage',
        inputTokens: Number(usage.input_tokens ?? 0),
        outputTokens: Number(usage.output_tokens ?? 0),
        cachedTokens: Number(usage.cached_input_tokens ?? 0),
      }
    }

    case 'turn.failed': {
      const errorObj = e.error as Record<string, unknown> | undefined
      return {
        type: 'error',
        kind: 'unknown',
        message: String(errorObj?.message ?? ''),
        retryable: false,
      }
    }

    case 'error':
      return {
        type: 'error',
        kind: 'unknown',
        message: String(e.message ?? ''),
        retryable: false,
      }

    default:
      return null
  }
}
