/**
 * Antigravity adapter — wraps @sanchaymittal/antigravity-cli in-process.
 * Auth: AG sidecar auto-discovered from a running `ag` process. No API key.
 *
 * Uses dynamic import() to load CommonJS AG modules from ESM context.
 * Type declarations live in src/antigravity-cli.d.ts.
 *
 * Note: AG's runAgent does not surface tool_call/tool_result events through its
 * public logger interface (printToolCall writes directly to process.stderr).
 * This adapter emits message + done + error only. Usage events are unavailable
 * because AG has no streaming token-count callback — snapshotUsage/diffUsage
 * require a completed run and produce no yield-able event after drain.
 */

import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent } from '../adapter.js'
import type { runAgent as RunAgentFn } from '@sanchaymittal/antigravity-cli/src/agent'
import type { resolveModel as ResolveModelFn } from '@sanchaymittal/antigravity-cli/src/models'
import type {
  initMcpServers as InitMcpServersFn,
  shutdownMcpServers as ShutdownMcpServersFn,
} from '@sanchaymittal/antigravity-cli/src/mcp/client'
import type { discoverSidecar as DiscoverSidecarFn } from '@sanchaymittal/antigravity-cli/src/sidecar/discovery'

// Static model list — mirrors MODEL_MAP primary (non-hidden) keys from
// @sanchaymittal/antigravity-cli/src/models.js. Update if models.js changes.
const DEFAULT_MODEL_KEY = 'antigravity-gemini-3-flash'
const SUPPORTED_MODELS = [
  'antigravity-gemini-3-flash',
  'antigravity-gemini-3.1-pro-high',
  'antigravity-gemini-3.1-pro-low',
  'antigravity-claude-sonnet-4-6',
  'antigravity-claude-opus-4-6-thinking',
  'antigravity-gpt-oss-120b',
] as const

type AgMcpData = { tools: unknown[]; clients: Map<string, unknown> }

async function loadAgModules() {
  const [modelsModule, agentModule, mcpModule, sidecarModule] = await Promise.all([
    import('@sanchaymittal/antigravity-cli/src/models'),
    import('@sanchaymittal/antigravity-cli/src/agent'),
    import('@sanchaymittal/antigravity-cli/src/mcp/client'),
    import('@sanchaymittal/antigravity-cli/src/sidecar/discovery'),
  ])
  return {
    resolveModel: modelsModule.resolveModel as typeof ResolveModelFn,
    runAgent: agentModule.runAgent as typeof RunAgentFn,
    initMcpServers: mcpModule.initMcpServers as typeof InitMcpServersFn,
    shutdownMcpServers: mcpModule.shutdownMcpServers as typeof ShutdownMcpServersFn,
    discoverSidecar: sidecarModule.discoverSidecar as typeof DiscoverSidecarFn,
  }
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  private _abort: AbortController | null = null

  supportedModels(): readonly string[] {
    return SUPPORTED_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    args.signal?.addEventListener('abort', () => ac.abort(), { once: true })

    yield { type: 'agent_init_started' }

    // Load AG modules — dynamic import keeps us in ESM while consuming CJS.
    let ag: Awaited<ReturnType<typeof loadAgModules>>
    try {
      ag = await loadAgModules()
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: `Failed to load @sanchaymittal/antigravity-cli: ${err instanceof Error ? err.message : String(err)}`,
      }
      return
    }

    let mcpData: AgMcpData | null = null

    // Fresh context shell — sidecarInfo=undefined triggers discovery probe.
    const ctx: Record<string, unknown> = {
      sidecarInfo: undefined,
      sidecarInfoTimestamp: 0,
      SIDECAR_CACHE_TTL: 60_000,
    }

    try {
      await ag.discoverSidecar(ctx)
      mcpData = await ag.initMcpServers({ cwd: args.cwd })
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    const modelKey = args.model ?? DEFAULT_MODEL_KEY
    const resolved = ag.resolveModel(modelKey)

    yield { type: 'agent_init_ok' }

    // Event bridge: runAgent fires sync logger callbacks → async generator yields.
    //
    // JS single-thread guarantee: between the `pending.length > 0` drain-empty
    // check and the `waitForEvent()` Promise constructor, no other code runs —
    // so there is no race between push() and the notify assignment.
    const pending: AgentEvent[] = []
    let notify: (() => void) | null = null
    let terminated = false

    function push(e: AgentEvent): void {
      if (terminated) return
      pending.push(e)
      const n = notify
      notify = null
      n?.()
    }

    function waitForEvent(): Promise<void> {
      // Re-check inside the factory to handle events that arrived between
      // the drain loop emptying and this call.
      if (pending.length > 0 || terminated) return Promise.resolve()
      return new Promise<void>(res => { notify = res })
    }

    const runPromise = ag.runAgent(
      ctx,
      args.intent,
      resolved.value,
      mcpData,
      {
        cwd: args.cwd,
        logger: {
          write: (s: string) => {
            // Throwing is the only way to interrupt runAgent — it has no
            // AbortSignal. The throw propagates through AG's async stack
            // and is caught by the .catch() below.
            if (ac.signal.aborted) throw new Error('cancelled')
            const text = String(s).trim()
            if (text) push({ type: 'message', text })
          },
          log: (...a: unknown[]) => {
            if (ac.signal.aborted) throw new Error('cancelled')
            const text = a.map(String).join(' ').trim()
            if (text) push({ type: 'message', text })
          },
          error: (...a: unknown[]) => {
            push({
              type: 'error',
              kind: 'unknown',
              message: a.map(String).join(' '),
              retryable: false,
            })
          },
        },
      },
    )
      .then(({ done }) => {
        push({ type: 'done', summary: done ? '' : 'max turns reached' })
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err)
        if (ac.signal.aborted || msg === 'cancelled') {
          push({
            type: 'error',
            kind: 'unknown',
            message: 'cancelled by orchestrator',
            retryable: false,
          })
        } else {
          push({ type: 'error', kind: 'unknown', message: msg, retryable: false })
        }
      })
      .finally(() => {
        terminated = true
        notify?.()
      })

    try {
      outer: while (true) {
        while (pending.length > 0) {
          const e = pending.shift()!
          yield e
          if (e.type === 'done' || e.type === 'error') break outer
        }
        if (terminated) break
        await waitForEvent()
        // Aborted with no queued events — emit cancellation and stop.
        if (ac.signal.aborted && pending.length === 0) {
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          break
        }
      }
    } finally {
      await runPromise.catch(() => {})
      if (mcpData) await ag.shutdownMcpServers(mcpData.clients).catch(() => {})
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}
