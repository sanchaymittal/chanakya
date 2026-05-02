import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { createOpencodeServer, createOpencodeClient } from '@opencode-ai/sdk'

type OpencodeServer = Awaited<ReturnType<typeof createOpencodeServer>>
type OpencodeClient = ReturnType<typeof createOpencodeClient>

export interface OpencodeAdapterOptions {
  port: number
  hostname?: string
  password?: string
}

const DEFAULT_SUPPORTED_MODELS = [
  'anthropic/claude-sonnet-4-5',
  'anthropic/claude-haiku-4-5',
  'anthropic/claude-opus-4-5',
  'openai/gpt-5',
  'openai/gpt-4.1',
  'opencode/opencode-zen',
] as const

export class OpencodeAgentAdapter implements AgentAdapter {
  readonly name = 'opencode' as const

  private _server: OpencodeServer | null = null
  private _client: OpencodeClient | null = null
  private _bootPromise: Promise<void> | null = null

  constructor(private readonly options: OpencodeAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }

  /** Idempotent boot. Subsequent dispatches reuse the server. */
  private async _boot(): Promise<void> {
    if (this._server) return
    if (this._bootPromise) return this._bootPromise
    this._bootPromise = (async () => {
      this._server = await createOpencodeServer({
        port: this.options.port,
        hostname: this.options.hostname ?? '127.0.0.1',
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

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    await this._boot()
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {}
}
