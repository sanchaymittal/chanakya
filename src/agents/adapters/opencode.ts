import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

// Lazy ESM dynamic import — @opencode-ai/sdk is ESM-only with an "exports" map // CI-allow-literal
// that defines only the "import" condition. Under tsconfig module:CommonJS, TS
// compiles `import('@opencode-ai/sdk')` to // CI-allow-literal
//   `Promise.resolve().then(() => __importStar(require('@opencode-ai/sdk')))` // CI-allow-literal
// which is still CJS `require()` and Node throws ERR_PACKAGE_PATH_NOT_EXPORTED.
// The fix is to evade the compiler with a `Function`-constructed dynamic
// import — body is a string so TS leaves `import()` intact as native ESM.
// CI-allow-literal
//
// Under vitest, however, the Function-trick bypasses vitest's module mocker
// and Node's vm-context throws `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. So
// we detect vitest and route through the tsc-compiled `require()` path —
// which IS intercepted by vitest's `vi.mock(...)`. Production stays on the
// Function trick.
const _dynamicImport = new Function('m', 'return import(m)') as <T>(m: string) => Promise<T>
// @ts-ignore TS2307 — moduleResolution:node10 cannot resolve "exports"; remove on tsconfig upgrade
type OpencodeSdk = typeof import('@opencode-ai/sdk') // CI-allow-literal
let _sdkPromise: Promise<OpencodeSdk> | null = null
function loadSdk(): Promise<OpencodeSdk> {
  if (!_sdkPromise) {
    if (typeof process !== 'undefined' && process.env.VITEST) {
      // @ts-ignore TS2307 — see note above
      _sdkPromise = import('@opencode-ai/sdk') as Promise<OpencodeSdk> // CI-allow-literal
    } else {
      _sdkPromise = _dynamicImport<OpencodeSdk>('@opencode-ai/sdk') // CI-allow-literal
    }
  }
  return _sdkPromise
}

type OpencodeServer = Awaited<ReturnType<OpencodeSdk['createOpencodeServer']>>
type OpencodeClient = ReturnType<OpencodeSdk['createOpencodeClient']>

export interface OpencodeAdapterOptions {
  port: number
  hostname?: string
  password?: string
}

// CI-allow-literal — adapter must invoke OpenCode SDK with provider/model strings;
// the registry-driven catalog cannot abstract the SDK call shape.
const DEFAULT_SUPPORTED_MODELS = [
  'anthropic/claude-sonnet-4-6', // CI-allow-literal
  'anthropic/claude-haiku-4-5', // CI-allow-literal
  'anthropic/claude-opus-4-5', // CI-allow-literal
  'openai/gpt-5', // CI-allow-literal
  'openai/gpt-4.1', // CI-allow-literal
  'opencode/opencode-zen', // CI-allow-literal
] as const

export class OpencodeAgentAdapter implements AgentAdapter {
  readonly name = 'opencode' as const

  private _server: OpencodeServer | null = null
  private _client: OpencodeClient | null = null
  private _bootPromise: Promise<void> | null = null
  private _sessionId: string | null = null
  private _currentMcpUrl: string | null = null

  constructor(private readonly options: OpencodeAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }

  /** Idempotent boot. Subsequent dispatches reuse the server. */
  private async _boot(mcpServerUrl?: string): Promise<void> {
    if (this._server) {
      if (mcpServerUrl && this._currentMcpUrl !== mcpServerUrl) {
        // URL changed — bounce the server.
        await this._shutdown()
      } else {
        return
      }
    }
    if (this._bootPromise) return this._bootPromise
    this._currentMcpUrl = mcpServerUrl ?? null
    this._bootPromise = (async () => {
      const config = mcpServerUrl
        ? {
            mcp: {
              chanakya: {
                type: 'remote' as const,
                url: mcpServerUrl,
                enabled: true,
              },
            },
          }
        : undefined
      const sdk = await loadSdk()
      this._server = await sdk.createOpencodeServer({
        port: this.options.port,
        hostname: this.options.hostname ?? '127.0.0.1',
        ...(config ? { config } : {}),
      })
      this._client = sdk.createOpencodeClient({
        baseUrl: this._server.url,
        ...(this.options.password
          ? { headers: { authorization: `Basic ${Buffer.from(`opencode:${this.options.password}`).toString('base64')}` } }
          : {}),
      })
    })()
    return this._bootPromise
  }

  private async _shutdown(): Promise<void> {
    if (!this._server) return
    await this._server.close()
    this._server = null
    this._client = null
    this._bootPromise = null
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    let sessionId: string | undefined
    let _it: AsyncIterator<any> | undefined
    let _firstEvtPromise: Promise<IteratorResult<any>> | undefined

    try {
      await this._boot(args.mcpServerUrl)
      if (!this._client) throw new Error('client not initialized after boot')

      const [providerID, ...rest] = args.model.split('/')
      const modelID = rest.join('/')
      if (!providerID || !modelID) {
        throw new Error(`Invalid model id ${args.model} — expected <provider>/<model>`)
      }

      // Create session. SDK 1.14+ wraps the response in `{ data, request, response }`
      // so the session ID is at `result.data.id`, not `result.id`.
      const sessionResult = await (this._client as any).session.create({})
      sessionId = sessionResult?.data?.id ?? sessionResult?.id
      if (!sessionId) throw new Error('session.create() did not return a session id')
      this._sessionId = sessionId

      // Open the event stream and immediately prime the async iterator to force
      // the underlying SSE HTTP GET to connect BEFORE the prompt fires.
      // Without priming, `createSseClient` returns a lazy generator whose `fetch()`
      // only runs on the first `next()` call — which is too late when `promptAsync`
      // resolves quickly and the server emits `session.idle` in the gap.
      const { stream: eventStream } = await (this._client as any).event.subscribe()
      _it = (eventStream as AsyncIterable<any>)[Symbol.asyncIterator]()
      // Kick off SSE GET now, before the prompt fires. Attach a no-op handler
      // so the floating promise can't trigger an unhandled rejection if the
      // SSE fetch errors before we await it. We re-throw on the awaited path
      // below, which is wrapped in try/catch.
      _firstEvtPromise = _it.next()
      _firstEvtPromise.catch(() => { /* awaited below; rejection surfaced there */ })

      // Fire prompt asynchronously — SSE is already connected
      await (this._client as any).session.promptAsync({
        path: { id: sessionId },
        body: {
          model: { providerID, modelID },
          agent: 'build',
          parts: [{ type: 'text', text: args.intent }],
        },
      })

      yield { type: 'agent_init_ok' }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      yield { type: 'agent_init_failed', reason: msg }
      return
    }

    // Yield first event (from primed iterator), then drain the rest. If the
    // SSE GET rejected during the prompt window, surface it as an `error`
    // event instead of throwing out of the generator.
    if (!_firstEvtPromise || !sessionId) return

    let cur: IteratorResult<any>
    try {
      cur = await _firstEvtPromise
    } catch (err) {
      yield {
        type: 'error',
        kind: 'unknown',
        message: err instanceof Error ? err.message : String(err),
        retryable: true,
      }
      return
    }
    while (!cur.done) {
      const evt = cur.value
      const out = translateEvent(evt, sessionId)
      if (out) {
        yield out
        if (out.type === 'done' || out.type === 'error') return
      }
      cur = await _it!.next()
    }
  }

  async cancel(): Promise<void> {
    if (!this._client || !this._sessionId) return
    await (this._client as any).session.abort({ path: { id: this._sessionId } }).catch(() => {})
  }
}

export function translateEvent(evt: any, sessionId: string): AgentEvent | null {
  if (evt?.properties?.sessionID && evt.properties.sessionID !== sessionId) return null
  switch (evt?.type) {
    case 'message.part.updated': {
      const part = evt.properties?.part
      if (!part) return null
      if (part.type === 'reasoning') return { type: 'thought', text: String(part.text ?? '') }
      if (part.type === 'text')      return { type: 'message', text: String(part.text ?? '') }
      if (part.type === 'tool')      return {
        type: 'tool_call',
        name: String(part.tool ?? ''),
        args: part.input ?? {},
        callId: String(part.callID ?? part.id ?? ''),
      }
      return null
    }
    case 'message.updated': {
      const tokens = evt.properties?.message?.tokens
      if (tokens && typeof tokens.input === 'number') {
        return {
          type: 'usage',
          inputTokens: Number(tokens.input ?? 0),
          outputTokens: Number(tokens.output ?? 0),
          cachedTokens: Number(tokens.cached ?? 0),
        }
      }
      return null
    }
    case 'session.idle': return { type: 'done', summary: '' }
    case 'session.error': return {
      type: 'error',
      kind: 'unknown',
      // SDK error shape: { name, data: { message } } — fall back to top-level .message
      message: String(
        evt.properties?.error?.data?.message ??
        evt.properties?.error?.message ??
        'unknown error'
      ),
      retryable: false,
    }
    default: return null
  }
}
