import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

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

  constructor(private readonly options: OpencodeAdapterOptions) {}

  supportedModels(): readonly string[] {
    return DEFAULT_SUPPORTED_MODELS
  }

  async quota(): Promise<QuotaState> {
    return { remaining: 'unknown', healthy: true }
  }

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {
    // No active session yet.
  }
}
