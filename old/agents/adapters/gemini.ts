import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

// Lazy ESM dynamic import — @google/gemini-cli-core is ESM-only with "exports" map // CI-allow-literal
// but no "main" field. The project's tsconfig module:CommonJS compiles static `import` to
// `require()`, which Node rejects with ERR_PACKAGE_PATH_NOT_EXPORTED. Dynamic import() is
// preserved as ESM at compile time and resolves at runtime. CI-allow-literal
// @ts-ignore TS2307 — moduleResolution:node10 cannot resolve "exports"; remove on tsconfig upgrade
type GeminiSdk = typeof import('@google/gemini-cli-core') // CI-allow-literal
let _sdkPromise: Promise<GeminiSdk> | null = null
function loadSdk(): Promise<GeminiSdk> {
  if (!_sdkPromise) {
    // @ts-ignore TS2307 — see note above; remove when tsconfig upgrades to bundler/node16
    _sdkPromise = import('@google/gemini-cli-core') // CI-allow-literal
  }
  return _sdkPromise
}

export interface GeminiAdapterOptions {
  /** Override the working directory passed to Config. Defaults to process.cwd(). */
  targetDir?: string
}

// CI-allow-literal — adapter must invoke Gemini SDK with model strings
const DEFAULT_SUPPORTED_MODELS = [
  'gemini-3.1-pro-preview', // CI-allow-literal
  'gemini-3.1-flash', // CI-allow-literal
  'gemini-3.1-flash-lite-preview', // CI-allow-literal
  'gemini-2.5-pro', // CI-allow-literal
  'gemini-2.5-flash', // CI-allow-literal
] as const

export class GeminiAgentAdapter implements AgentAdapter {
  readonly name = 'gemini' as const

  private _abort: AbortController | null = null

  constructor(private readonly options: GeminiAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    yield { type: 'agent_init_started' }

    try {
      const sdk = await loadSdk()

      // Build mcpServers config if a URL was provided.
      // MCPServerConfig positional signature (verified against
      // @google/gemini-cli-core@0.42.0-nightly dist/src/config/config.d.ts): // CI-allow-literal
      //   (command, args, env, cwd, url, httpUrl, headers, tcp, type, ...)
      // The SDK warns that httpUrl (slot 6) is deprecated; the supported path
      // is url (slot 5) + type:'http' (slot 9), which routes through
      // StreamableHTTPClientTransport in dist/src/tools/mcp-client.js.
      const mcpServers: Record<string, InstanceType<GeminiSdk['MCPServerConfig']>> = {}
      if (args.mcpServerUrl) {
        mcpServers['chanakya'] = new sdk.MCPServerConfig(
          undefined, // command
          undefined, // args
          undefined, // env
          undefined, // cwd
          args.mcpServerUrl, // url
          undefined, // httpUrl (deprecated)
          undefined, // headers
          undefined, // tcp
          'http',    // type — selects StreamableHTTPClientTransport
        )
      }

      // sessionId is required: Config.promptId proxies to _sessionId, and
      // ChatRecordingService.initialize → sanitizeFilenamePart(undefined)
      // crashes during GeminiClient.startChat without it.
      const sessionId =
        (args as { sessionId?: string }).sessionId ??
        (typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `chanakya-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)

      const config = new sdk.Config({
        sessionId,
        targetDir: args.sandboxRoot,
        model: args.model,
        mcpEnabled: args.mcpServerUrl != null,
        ...(Object.keys(mcpServers).length > 0 ? { mcpServers } : {}),
        // Disable sandboxing — chanakya manages the worktree directly
        toolSandboxing: false,
        approvalMode: 'yolo' as any,
        // Pass OAuth env flag: GOOGLE_GENAI_USE_GCA=true lets SDK find ~/.gemini/oauth_creds.json
      } as any)

      await config.initialize()

      // Config.initialize() does NOT bind an auth method or create the
      // ContentGenerator. Without this, GeminiClient.generateContent throws
      // "Content generator not initialized". Resolve auth from env (honoring
      // GOOGLE_GENAI_USE_GCA / GEMINI_API_KEY / GOOGLE_GENAI_USE_VERTEXAI) and
      // fall back to LOGIN_WITH_GOOGLE so the adapter works on Pro OAuth out
      // of the box. API key, if present, is forwarded as the second arg.
      type AuthTypeStr = (typeof sdk.AuthType)[keyof typeof sdk.AuthType]
      const detected = (sdk as { getAuthTypeFromEnv?: () => AuthTypeStr | undefined }).getAuthTypeFromEnv?.()
      const authType: AuthTypeStr = detected ?? sdk.AuthType.LOGIN_WITH_GOOGLE
      await config.refreshAuth(authType, process.env.GEMINI_API_KEY)

      const protocol = new sdk.LegacyAgentProtocol({ config })
      const session = new sdk.AgentSession(protocol)

      this._abort = new AbortController()
      const signal = args.signal ?? this._abort.signal

      // Wire abort signal → session abort
      const onAbort = () => { void session.abort() }
      signal.addEventListener('abort', onAbort, { once: true })

      yield { type: 'agent_init_ok' }

      try {
        for await (const evt of session.sendStream({
          message: { content: [{ type: 'text', text: args.intent }] },
        })) {
          if (signal.aborted) {
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
            return
          }
          const out = translateAgentEvent(evt)
          if (!out) continue
          yield out
          if (out.type === 'done' || out.type === 'error') return
        }
        // Stream ended without agent_end — synthesize done
        yield { type: 'done', summary: '' }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
      } finally {
        signal.removeEventListener('abort', onAbort)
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

/**
 * Translate a @google/gemini-cli-core AgentEvent to chanakya's AgentEvent union. // CI-allow-literal
 * Exported for unit testing.
 */
export function translateAgentEvent(evt: any): AgentEvent | null {
  if (!evt || typeof evt.type !== 'string') return null

  switch (evt.type) {
    case 'message': {
      if (evt.role !== 'agent' && evt.role !== 'developer') return null
      const parts: any[] = evt.content ?? []
      // Yield thought for thought content parts, message for text
      for (const part of parts) {
        if (part.type === 'thought') return { type: 'thought', text: String(part.thought ?? '') }
        if (part.type === 'text')    return { type: 'message', text: String(part.text ?? '') }
      }
      return null
    }

    case 'tool_request':
      return {
        type: 'tool_call',
        name: String(evt.name ?? ''),
        args: (evt.args as Record<string, unknown>) ?? {},
        callId: String(evt.requestId ?? ''),
      }

    case 'tool_response':
      return {
        type: 'tool_result',
        callId: String(evt.requestId ?? ''),
        result: evt.content ?? evt.data ?? null,
      }

    case 'usage':
      return {
        type: 'usage',
        inputTokens: Number(evt.inputTokens ?? 0),
        outputTokens: Number(evt.outputTokens ?? 0),
        cachedTokens: Number(evt.cachedTokens ?? 0),
      }

    case 'agent_end':
      if (evt.reason === 'aborted') {
        return { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
      }
      return { type: 'done', summary: String(evt.data?.summary ?? '') }

    case 'error': {
      const status = String(evt.status ?? '')
      let kind: import('../adapter').AgentErrorKind = 'unknown'
      if (status === 'RESOURCE_EXHAUSTED') kind = 'rate_limit'
      else if (status === 'UNAUTHENTICATED' || status === 'PERMISSION_DENIED') kind = 'auth'
      else if (status === 'CANCELLED') kind = 'unknown'
      return {
        type: 'error',
        kind,
        message: String(evt.message ?? 'unknown error'),
        retryable: !evt.fatal,
      }
    }

    // Intentionally ignored event types
    case 'initialize':
    case 'session_update':
    case 'agent_start':
    case 'tool_update':
    case 'elicitation_request':
    case 'elicitation_response':
    case 'custom':
      return null

    default:
      return null
  }
}
