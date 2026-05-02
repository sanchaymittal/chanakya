// src/agents/adapters/antigravity.ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { MODEL_MAP } from '@sanchaymittal/antigravity-cli/src/models'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export interface AntigravityAdapterOptions {
  /** Maximum turns before runAgent gives up. AG library default = 50. */
  maxTurns?: number
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  private _mcpConfigSnapshot: { path: string; existed: boolean; content?: string } | null = null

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

  private async _writeMcpConfig(sandboxRoot: string, mcpServerUrl: string | undefined): Promise<void> {
    if (!mcpServerUrl) return
    const dir = path.join(sandboxRoot, '.ag')
    const file = path.join(dir, 'mcp.json')
    await fs.mkdir(dir, { recursive: true })
    let existed = false
    let content: string | undefined
    try {
      content = await fs.readFile(file, 'utf8')
      existed = true
    } catch { /* absent */ }
    this._mcpConfigSnapshot = { path: file, existed, content }
    const cfg = {
      mcpServers: {
        chanakya: {
          type: 'http',
          url: mcpServerUrl,
          enabled: true,
        },
      },
    }
    await fs.writeFile(file, JSON.stringify(cfg, null, 2), 'utf8')
  }

  private async _restoreMcpConfig(sandboxRoot: string): Promise<void> {
    if (!this._mcpConfigSnapshot) return
    const { path: file, existed, content } = this._mcpConfigSnapshot
    this._mcpConfigSnapshot = null
    try {
      if (existed && typeof content === 'string') {
        await fs.writeFile(file, content, 'utf8')
      } else {
        await fs.rm(file, { force: true })
      }
    } catch { /* best-effort */ }
  }
}
