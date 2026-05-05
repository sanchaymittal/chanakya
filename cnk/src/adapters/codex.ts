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
 *     command_execution→ tool_call (name='bash')
 *     file_change      → tool_call (name='file_change')
 *     mcp_tool_call    → tool_call (name='<server>.<tool>')
 *     web_search       → tool_call (name='web_search')
 *     error            → error
 *     todo_list        → dropped
 *   turn.completed     → usage
 *   turn.failed        → error
 *   error              → error
 */

import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentEvent,
} from '../adapter.js'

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

    let codexThread: { runStreamed: (input: string, opts: { signal: AbortSignal }) => Promise<{ events: AsyncGenerator<unknown> }> }
    try {
      const sdk = await import('@openai/codex-sdk')
      const codex = new sdk.Codex({
        apiKey: this._options.apiKey ?? process.env.OPENAI_API_KEY,
        baseUrl: this._options.baseUrl,
        codexPathOverride: this._options.codexPathOverride,
      })
      codexThread = codex.startThread({
        model: args.model,
        workingDirectory: args.cwd,
        skipGitRepoCheck: this._options.skipGitRepoCheck ?? false,
        sandboxMode: this._options.sandboxMode ?? 'workspace-write',
        approvalPolicy: this._options.approvalPolicy ?? 'never',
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
      yield {
        type: 'error',
        kind: 'unknown',
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      }
      return
    }

    try {
      for await (const evt of stream.events) {
        if (ac.signal.aborted) {
          yield {
            type: 'error',
            kind: 'unknown',
            message: 'cancelled',
            retryable: false,
          }
          return
        }
        const out = translateThreadEvent(evt)
        if (!out) continue
        yield out
        if (out.type === 'done' || out.type === 'error') return
      }
      // Stream ended without explicit terminal — synthesize one so the
      // subagent-store sees a terminal event and tail.terminalReached flips.
      yield { type: 'done', summary: '' }
    } catch (err: unknown) {
      yield {
        type: 'error',
        kind: 'unknown',
        message: err instanceof Error ? err.message : String(err),
        retryable: false,
      }
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}

/**
 * Translate one Codex ThreadEvent into a single AgentEvent (or null to drop).
 * Exported for unit tests.
 */
export function translateThreadEvent(evt: unknown): AgentEvent | null {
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
        case 'command_execution':
          return {
            type: 'tool_call',
            name: 'bash',
            args: {
              command: item.command,
              exit_code: item.exit_code,
              status: item.status,
            },
            callId: String(item.id ?? ''),
          }
        case 'file_change':
          return {
            type: 'tool_call',
            name: 'file_change',
            args: { changes: item.changes ?? [], status: item.status },
            callId: String(item.id ?? ''),
          }
        case 'mcp_tool_call':
          return {
            type: 'tool_call',
            name: `${String(item.server ?? '')}.${String(item.tool ?? '')}`,
            args: (item.arguments as Record<string, unknown>) ?? {},
            callId: String(item.id ?? ''),
          }
        case 'web_search':
          return {
            type: 'tool_call',
            name: 'web_search',
            args: { query: item.query },
            callId: String(item.id ?? ''),
          }
        case 'error':
          return {
            type: 'error',
            kind: 'unknown',
            message: String(item.message ?? ''),
            retryable: false,
          }
        case 'todo_list':
          // Plan updates are dropped today; chanakya logs only terminal items.
          return null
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
