// src/agents/adapters/antigravity.ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { MODEL_MAP } from '@sanchaymittal/antigravity-cli/src/models'

export interface AntigravityAdapterOptions {
  /** Maximum turns before runAgent gives up. AG library default = 50. */
  maxTurns?: number
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  constructor(private readonly options: AntigravityAdapterOptions) {}

  supportedModels(): readonly string[] {
    return Object.keys(MODEL_MAP)
  }

  async quota(): Promise<QuotaState> {
    return { remaining: 'unknown', healthy: true }
  }

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {}
}
