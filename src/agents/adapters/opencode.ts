import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
// @ts-ignore TS2307 — tsconfig moduleResolution:node10 cannot resolve package.json "exports"
// fields; the SDK ships no "main". Runtime (vitest, node) resolves via the "." export. Remove
// when tsconfig upgrades to bundler/node16.
import { createOpencodeServer, createOpencodeClient } from '@opencode-ai/sdk' // CI-allow-literal

type OpencodeServer = Awaited<ReturnType<typeof createOpencodeServer>>
type OpencodeClient = ReturnType<typeof createOpencodeClient>

export interface OpencodeAdapterOptions {
  port: number
  hostname?: string
  password?: string
}

// CI-allow-literal — adapter must invoke OpenCode SDK with provider/model strings;
// the registry-driven catalog cannot abstract the SDK call shape.
const DEFAULT_SUPPORTED_MODELS = [
  'anthropic/claude-sonnet-4-5', // CI-allow-literal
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
      this._server = await createOpencodeServer({
        port: this.options.port,
        hostname: this.options.hostname ?? '127.0.0.1',
        ...(config ? { config } : {}),
      })
      this._client = createOpencodeClient({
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
    await this._boot(args.mcpServerUrl)
    if (!this._client) throw new Error('client not initialized after boot')

    const [providerID, ...rest] = args.model.split('/')
    const modelID = rest.join('/')
    if (!providerID || !modelID) {
      throw new Error(`Invalid model id ${args.model} — expected <provider>/<model>`)
    }

    // Create session
    const session = await (this._client as any).session.create({})
    this._sessionId = session.id

    // Open the event stream BEFORE issuing the prompt to avoid missing early events.
    const eventStream = (this._client as any).events()

    // Fire prompt asynchronously
    await (this._client as any).session.promptAsync({
      path: { id: session.id },
      body: {
        model: { providerID, modelID },
        agent: 'build',
        parts: [{ type: 'text', text: args.intent }],
      },
    })

    for await (const evt of eventStream) {
      const out = translateEvent(evt, session.id)
      if (!out) continue
      yield out
      if (out.type === 'done' || out.type === 'error') return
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
      message: String(evt.properties?.error?.message ?? 'unknown error'),
      retryable: false,
    }
    default: return null
  }
}
