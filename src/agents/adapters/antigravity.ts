// src/agents/adapters/antigravity.ts
//
// Why static (not lazy dynamic) imports for the AG SDK package: CI-allow-literal
// the package is CommonJS, not ESM-only — a static `import` compiles to a
// `require()` that Node CJS resolves cleanly at module load. The lazy
// `loadSdk()` pattern in `opencode.ts` and `codex.ts` is specific to ESM-only
// SDKs whose `package.json "exports"` map breaks `require()` (see
// `reference_opencode_sdk_esm_tsconfig.md`). AG SDK has no such issue.
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { MODEL_MAP, resolveModel, DEFAULT_MODEL_KEY } from '@sanchaymittal/antigravity-cli/src/models' // CI-allow-literal
import { runAgent } from '@sanchaymittal/antigravity-cli/src/agent' // CI-allow-literal
import { discoverSidecar } from '@sanchaymittal/antigravity-cli/src/sidecar/discovery' // CI-allow-literal
import { snapshotUsage, diffUsage } from '@sanchaymittal/antigravity-cli/src/sidecar/usage' // CI-allow-literal
import { initMcpServers, shutdownMcpServers } from '@sanchaymittal/antigravity-cli/src/mcp/client' // CI-allow-literal
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

// Options reserved for future use. `maxTurns` was previously declared but never
// forwarded to runAgent (AG library default 50), creating dead code per
// PR #314 review. Removed until there is a real plumb-through.
export type AntigravityAdapterOptions = Record<string, never>

class EventQueue {
  private _events: AgentEvent[] = []
  private _waiters: Array<(e: AgentEvent | null) => void> = []
  private _ended = false

  push(e: AgentEvent): void {
    if (this._ended) return
    const w = this._waiters.shift()
    if (w) {
      // Hand directly to waiter; do NOT also buffer in _events. If we did both, drain()
      // would yield the event once via the resolved waiter and again on the next loop
      // iteration that finds it in _events — duplicate-yield bug flagged in PR #314 review.
      w(e)
    } else {
      this._events.push(e)
    }
  }

  end(terminal?: AgentEvent): void {
    if (this._ended) return
    this._ended = true
    if (terminal) this._events.push(terminal)
    while (this._waiters.length > 0) {
      const w = this._waiters.shift()!
      w(this._events.shift() ?? null)
    }
  }

  async *drain(): AsyncIterable<AgentEvent> {
    while (true) {
      if (this._events.length > 0) {
        const e = this._events.shift()!
        yield e
        if (e.type === 'done' || e.type === 'error') return
        continue
      }
      if (this._ended) return
      const e = await new Promise<AgentEvent | null>(resolve => this._waiters.push(resolve))
      if (!e) return
      yield e
      if (e.type === 'done' || e.type === 'error') return
    }
  }
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  private _mcpConfigSnapshot: { path: string; existed: boolean; content?: string } | null = null
  private _cancelled = false

  constructor(private readonly options: AntigravityAdapterOptions) {}

  supportedModels(): readonly string[] {
    return Object.keys(MODEL_MAP)
  }

  async quota(): Promise<QuotaState> {
    return { remaining: 'unknown', healthy: true }
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._cancelled = false
    yield { type: 'agent_init_started' }

    // Honor caller-supplied AbortSignal for interface parity with Codex / OpenCode adapters.
    // The chanakya idle watchdog aborts via signal, not via adapter.cancel().
    args.signal?.addEventListener('abort', () => { this._cancelled = true })

    let mcpData: { tools: any[]; clients: Map<string, unknown> } | null = null
    let usageBefore: Record<string, unknown> | null = null

    try {
      await this._writeMcpConfig(args.sandboxRoot, args.mcpServerUrl)

      // discoverSidecar(ctx) reads ctx.sidecarInfo for cache-hit check on entry;
      // create the ctx shell first (sidecarInfo=undefined → cache miss → fresh probe).
      const ctx: any = { sidecarInfo: undefined, sidecarInfoTimestamp: 0, SIDECAR_CACHE_TTL: 60_000 }
      const sidecarInfo = await discoverSidecar(ctx)
      // snapshotUsage() is synchronous (returns a plain object, not a Promise).
      try { usageBefore = snapshotUsage() } catch { usageBefore = null }
      mcpData = await initMcpServers({ cwd: args.sandboxRoot })

      const modelKey = args.model || DEFAULT_MODEL_KEY
      const resolved = resolveModel(modelKey)
      if (!resolved) {
        yield { type: 'agent_init_failed', reason: `Unknown AG model: ${modelKey}` }
        return
      }

      yield { type: 'agent_init_ok' }

      try {
        const queue = new EventQueue()
        const cancelCheck = () => {
          if (this._cancelled) {
            throw new Error('cancelled')
          }
        }

        const runPromise = runAgent(
          ctx,
          args.intent,
          resolved.value,
          mcpData,
          {
            cwd: args.sandboxRoot,
            logger: {
              write: (s: string) => {
                cancelCheck()
                queue.push({ type: 'message', text: String(s) })
              },
              log: (...a: unknown[]) => {
                cancelCheck()
                queue.push({ type: 'message', text: a.map(String).join(' ') })
              },
              error: (...a: unknown[]) => {
                queue.push({ type: 'error', kind: 'unknown', message: a.map(String).join(' '), retryable: false })
              },
            },
          },
        )
          .then(({ done }) => {
            queue.end({ type: 'done', summary: done ? '' : 'max turns reached' })
          })
          .catch(err => {
            const msg = err instanceof Error ? err.message : String(err)
            if (msg === 'cancelled') {
              queue.end({ type: 'error', kind: 'unknown', message: 'cancelled by orchestrator', retryable: false })
            } else {
              queue.end({ type: 'error', kind: 'unknown', message: msg, retryable: false })
            }
          })

        yield* queue.drain()

        // Ensure we wait for runPromise to settle so we don't orphan the H2 calls.
        await runPromise.catch(() => {})

        // Usage diff after run
        if (usageBefore) {
          try {
            const usageAfter = snapshotUsage()
            const dd = diffUsage(usageBefore, usageAfter) as Record<string, unknown>
            // Note: AG usage tokens could be surfaced here if we had a way to emit events after drain.
            // For now, we follow the plan and let it settle.
            if (typeof dd.input_tokens === 'number' || typeof dd.output_tokens === 'number') {
              // Future: yield usage event if possible, but drain() has already finished if we are here.
            }
          } catch { /* ignore */ }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      yield { type: 'agent_init_failed', reason: msg }
    } finally {
      if (mcpData) await shutdownMcpServers(mcpData.clients).catch(() => {})
      await this._restoreMcpConfig(args.sandboxRoot).catch(() => {})
    }
  }

  async cancel(): Promise<void> {
    this._cancelled = true
  }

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
