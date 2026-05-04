import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

// Lazy ESM dynamic import — @openai/codex-sdk is ESM-only with an "exports" // CI-allow-literal
// map that defines only the "import" condition. Under tsconfig module:CommonJS,
// TS compiles `import('@openai/codex-sdk')` to // CI-allow-literal
//   `Promise.resolve().then(() => __importStar(require('@openai/codex-sdk')))` // CI-allow-literal
// which is still CJS `require()` and Node throws ERR_PACKAGE_PATH_NOT_EXPORTED.
// The fix is to evade the compiler with a `Function`-constructed dynamic
// import: the body is a string, so TS leaves `import()` intact as native ESM.
// CI-allow-literal
// Under vitest the Function-trick bypasses the module mocker and Node's
// vm-context throws ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING; route through the
// tsc-compiled `require()` path (intercepted by `vi.mock(...)`) instead.
// Production stays on the Function trick.
const _dynamicImport = new Function('m', 'return import(m)') as <T>(m: string) => Promise<T>
// @ts-ignore TS2307 — moduleResolution:node10 cannot resolve ESM "exports"; remove on tsconfig upgrade
type CodexSdk = typeof import('@openai/codex-sdk') // CI-allow-literal
let _sdkPromise: Promise<CodexSdk> | null = null
function loadSdk(): Promise<CodexSdk> {
  if (!_sdkPromise) {
    if (typeof process !== 'undefined' && process.env.VITEST) {
      // @ts-ignore TS2307 — see note above
      _sdkPromise = import('@openai/codex-sdk') as Promise<CodexSdk> // CI-allow-literal
    } else {
      _sdkPromise = _dynamicImport<CodexSdk>('@openai/codex-sdk') // CI-allow-literal
    }
  }
  return _sdkPromise
}

export interface CodexAdapterOptions {
  /** OpenAI API key — injected as OPENAI_API_KEY env on the spawned child. */
  apiKey?: string
  /** Override OpenAI base URL (e.g. for proxy). */
  baseUrl?: string
  /** Path to codex CLI binary, only needed when @openai/codex lookup fails. */
  codexPathOverride?: string
  /** Sandbox mode: read-only | workspace-write | danger-full-access. Default workspace-write. */
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Approval policy: never | on-request | on-failure | untrusted. Default never. */
  approvalPolicy?: 'never' | 'on-request' | 'on-failure' | 'untrusted'
}

// CI-allow-literal — adapter must invoke Codex SDK with model strings;
// registry-driven catalog cannot abstract the SDK call shape.
const DEFAULT_SUPPORTED_MODELS = [
  'gpt-5.4', // CI-allow-literal — works on ChatGPT-tier auth (confirmed 2026-05-02)
  'gpt-5', // CI-allow-literal
  'gpt-4.1', // CI-allow-literal
  'gpt-4o', // CI-allow-literal
  'o3', // CI-allow-literal
] as const

export class CodexAgentAdapter implements AgentAdapter {
  readonly name = 'codex' as const

  _abort: AbortController | null = null

  constructor(private readonly options: CodexAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> {
    // Codex CLI doesn't expose remaining quota; treat as healthy unless auth fails at start.
    return { remaining: 'unknown', healthy: true }
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    try {
      const sdk = await loadSdk()
      const codex = new sdk.Codex({
        apiKey: this.options.apiKey,
        baseUrl: this.options.baseUrl,
        codexPathOverride: this.options.codexPathOverride,
      })

      const thread = codex.startThread({
        model: args.model,
        workingDirectory: args.sandboxRoot,
        skipGitRepoCheck: false,
        sandboxMode: this.options.sandboxMode ?? 'workspace-write',
        approvalPolicy: this.options.approvalPolicy ?? 'never',
      })

      this._abort = new AbortController()

      const { events } = await thread.runStreamed(args.intent, {
        signal: args.signal ?? this._abort.signal,
      })

      yield { type: 'agent_init_ok' }

      try {
        for await (const evt of events) {
          const out = translateThreadEvent(evt)
          if (out) yield out
          if (out?.type === 'done' || out?.type === 'error') return
        }
        // No explicit done from stream — synthesize one so chanakya doesn't hang.
        yield { type: 'done', summary: '' }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      yield { type: 'agent_init_failed', reason: msg }
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}

export function translateThreadEvent(evt: any): AgentEvent | null {
  switch (evt?.type) {
    case 'thread.started':
      return { type: 'thought', text: `[thread ${evt.thread_id}]` }

    case 'item.completed': {
      const item = evt.item ?? {}
      switch (item.type) {
        case 'agent_message':
          return { type: 'message', text: String(item.text ?? '') }
        case 'reasoning':
          return { type: 'thought', text: String(item.text ?? '') }
        case 'command_execution':
          return {
            type: 'tool_call',
            name: 'bash',
            args: { command: item.command, exit_code: item.exit_code },
            callId: String(item.id ?? ''),
          }
        case 'file_change':
          return {
            type: 'tool_call',
            name: 'file_change',
            args: { changes: item.changes ?? [] },
            callId: String(item.id ?? ''),
          }
        case 'mcp_tool_call':
          return {
            type: 'tool_call',
            name: `${item.server}.${item.tool}`,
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
          return { type: 'error', kind: 'unknown', message: String(item.message ?? ''), retryable: false }
        case 'todo_list':
          return null
        default:
          return null
      }
    }

    case 'turn.completed': {
      const u = evt.usage ?? {}
      return {
        type: 'usage',
        inputTokens: Number(u.input_tokens ?? 0),
        outputTokens: Number(u.output_tokens ?? 0),
        cachedTokens: Number(u.cached_input_tokens ?? 0),
      }
    }

    case 'turn.failed':
      return { type: 'error', kind: 'unknown', message: String(evt.error?.message ?? ''), retryable: false }

    case 'error':
      return { type: 'error', kind: 'unknown', message: String(evt.message ?? ''), retryable: false }

    default:
      return null
  }
}
