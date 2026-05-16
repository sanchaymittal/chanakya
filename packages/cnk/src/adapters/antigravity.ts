/**
 * Antigravity adapter — wraps @sanchaymittal/antigravity-cli in-process.
 * Auth: AG sidecar auto-discovered from a running `ag` process. No API key.
 *
 * Uses createRequire() to load CommonJS AG modules from ESM context, which
 * allows property-patching the mutable exports object (await import() returns
 * a frozen Module Namespace). Type declarations live in src/antigravity-cli.d.ts.
 *
 * AG's runAgent does not surface tool_call/tool_result events through its
 * public logger interface (printToolCall writes directly to process.stderr).
 * This adapter emits message + usage + done + error.
 *
 * Usage counts are estimated from char-counts at the _raw.callRawInference
 * boundary because the AG sidecar's GetModelResponse RPC currently returns
 * only {response}, with no usage/tokens/usageMetadata field. See
 * antigravity-usage-patch.ts and the cost-parity spec.
 */

import { createRequire } from 'node:module'
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent } from '../adapter.js'
import {
  installUsagePatch,
  attachAccumulator,
  readAccumulator,
  detachAccumulator,
} from './antigravity-usage-patch.js'
import type { runAgent as RunAgentFn } from '@sanchaymittal/antigravity-cli/src/agent'
import type { resolveModel as ResolveModelFn } from '@sanchaymittal/antigravity-cli/src/models'
import type {
  initMcpServers as InitMcpServersFn,
  shutdownMcpServers as ShutdownMcpServersFn,
} from '@sanchaymittal/antigravity-cli/src/mcp/client'
import type { discoverSidecar as DiscoverSidecarFn } from '@sanchaymittal/antigravity-cli/src/sidecar/discovery'

// AG agent.js hardcodes MAX_TURNS = 50 — duplicated here so the adapter can
// distinguish "real max-turns" (turns >= this) from "answered without
// task_complete" (turns < this) when AG returns done:false. Bump if AG bumps.
const MAX_TURNS_AG = 50

// Static model list — mirrors MODEL_MAP primary (non-hidden) keys from
// @sanchaymittal/antigravity-cli/src/models.js. Update if models.js changes.
const DEFAULT_MODEL_KEY = 'antigravity-gemini-3-flash'
const SUPPORTED_MODELS = [
  'antigravity-gemini-3-flash',
  'antigravity-gemini-3.1-pro-low',
  'antigravity-gemini-3.1-pro-high',
  'antigravity-claude-sonnet-4-6',
  'antigravity-claude-opus-4-6-thinking',
  'antigravity-gpt-oss-120b',
] as const

type AgMcpData = { tools: unknown[]; clients: Map<string, unknown> }

// createRequire gives back the mutable CJS exports object (Node holds in
// Module._cache), enabling property-patching of callRawInference. Using
// await import() here would return a frozen Module Namespace (TypeError on write).
const requireCjs = createRequire(import.meta.url)

async function loadAgModules() {
  // Install usage patch on the raw module BEFORE agent.js loads (or uses it).
  // rawMod is the same mutable object agent.js holds via its own require('./sidecar/raw'),
  // so our wrapper is observed at every callRawInference call site inside agent.js.
  const rawMod = requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/raw.js') as {
    callRawInference: (ctx: object, messages: unknown[], modelEnum: number, tools: unknown) => Promise<{ content?: unknown; toolCalls?: unknown[] }>
    [key: symbol]: boolean
  }
  installUsagePatch(rawMod)
  return {
    resolveModel:       requireCjs('@sanchaymittal/antigravity-cli/src/models.js').resolveModel as typeof ResolveModelFn,
    runAgent:           requireCjs('@sanchaymittal/antigravity-cli/src/agent.js').runAgent as typeof RunAgentFn,
    initMcpServers:     requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').initMcpServers as typeof InitMcpServersFn,
    shutdownMcpServers: requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').shutdownMcpServers as typeof ShutdownMcpServersFn,
    discoverSidecar:    requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/discovery.js').discoverSidecar as typeof DiscoverSidecarFn,
  }
}

/**
 * Char-to-token ratio lookup by model family prefix.
 * Source: Anthropic/Google/OpenAI published rule-of-thumb averages.
 * Documented as estimates via serviceTier: 'antigravity-estimate'.
 */
function ratioFor(modelKey: string): number {
  if (modelKey.includes('claude')) return 3.5
  if (modelKey.includes('gemini')) return 4.0
  if (modelKey.includes('gpt-oss')) return 4.0
  return 4.0 // default for unknown model families
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  private _abort: AbortController | null = null

  /**
   * Injection seam for tests. If set, replaces the real loadAgModules() call.
   * Tests assign a fake AG module factory here; production leaves this null.
   */
  _loadAgModules: (() => Promise<Awaited<ReturnType<typeof loadAgModules>>>) | null = null

  supportedModels(): readonly string[] {
    return SUPPORTED_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._abort = new AbortController()
    const ac = this._abort
    // fix-list antigravity.ts:66 (YELLOW): anonymous handler was never removed.
    // If caller's signal aborted after done/error, the stale listener would fire
    // ac.abort() on an already-finished controller — leaking intent across runs
    // and triggering spurious abort logs. Name the handler so finally can remove it.
    const onAbort = () => ac.abort()
    // B2: parity with claude/opencode — pre-check already-aborted signal so a
    // pre-cancelled caller surfaces as `cancelled` immediately rather than
    // racing first SDK call. Listener installed for post-start aborts; the
    // finally{} block below removes it via the named handler.
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', onAbort, { once: true })
    }

    yield { type: 'agent_init_started' }

    // Load AG modules — createRequire gives mutable CJS exports for patching.
    let ag: Awaited<ReturnType<typeof loadAgModules>>
    try {
      ag = await (this._loadAgModules ? this._loadAgModules() : loadAgModules())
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

    // Attach per-dispatch accumulator keyed by ctx (unique per start() call).
    // Placed before discoverSidecar so any init failure → turns===0 → no usage event.
    attachAccumulator(ctx)
    // runStartMs is set just before the runAgent promise so durationMs reflects
    // inference wall time only, excluding sidecar discovery + MCP init.
    let runStartMs = 0

    const modelKey = args.model ?? DEFAULT_MODEL_KEY
    let resolved: { value: number } | undefined
    try {
      const sidecar = await ag.discoverSidecar(ctx)
      if (sidecar === null) {
        throw new Error('Antigravity sidecar not discovered. Start the Antigravity app/sidecar, then retry cnk.')
      }
      mcpData = await ag.initMcpServers({ cwd: args.cwd })
      // fix-list antigravity.ts:103 (HIGH, seen 6×) + :134 (HIGH, seen 2×):
      // resolveModel was called OUTSIDE this try block. If it threw (unknown
      // model key, malformed registry, missing `value`) after initMcpServers
      // had already opened MCP server connections, the generator returned
      // without entering the finally block at L199 — leaking MCP clients
      // for the lifetime of the host process. Move it in here AND validate
      // the return shape so a malformed catalog cannot reach `.value`.
      const r = ag.resolveModel(modelKey) as unknown
      if (
        !r ||
        typeof r !== 'object' ||
        !('value' in r) ||
        typeof (r as { value: unknown }).value !== 'number'
      ) {
        throw new Error(`resolveModel returned invalid shape for "${modelKey}"`)
      }
      resolved = r as { value: number }
    } catch (err: unknown) {
      // Tear down anything initMcpServers opened before the throw.
      if (mcpData) await ag.shutdownMcpServers(mcpData.clients).catch(() => {})
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    yield { type: 'agent_init_ok' }

    // Event bridge: runAgent fires sync logger callbacks → async generator yields.
    //
    // JS single-thread guarantee: between the `pending.length > 0` drain-empty
    // check and the `waitForEvent()` Promise constructor, no other code runs —
    // so there is no race between push() and the notify assignment.
    const pending: AgentEvent[] = []
    let notify: (() => void) | null = null
    let terminated = false
    // Capture the model's last message so the terminal `done` envelope can
    // carry it as summary. AG's runAgent returns done:false whenever
    // task_complete wasn't called (agent.js:60-62 — model answers without
    // tool call → break → return done:false). Mis-labeling every such case
    // "max turns reached" hides the actual answer; real max-turns =
    // acc.turns >= MAX_TURNS_AG (50, hardcoded in AG agent.js:7).
    let lastMessage = ''

    function push(e: AgentEvent): void {
      if (terminated) return
      if (e.type === 'message' && typeof e.text === 'string' && e.text) {
        lastMessage = e.text
      }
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

    // Emit a session-level usage event before the terminal done/error.
    // All ops are synchronous (memory reads + Math.round) — no race risk.
    // usageEmitted flag guards against double-push if .then synchronously
    // throws and execution falls through to .catch.
    let usageEmitted = false
    function pushUsageEvent(): void {
      if (usageEmitted) return
      const acc = readAccumulator(ctx)
      if (!acc || acc.turns === 0) return // init failed before any inference
      usageEmitted = true
      const ratio = ratioFor(modelKey)
      push({
        type: 'usage',
        inputTokens:              Math.round(acc.inputChars / ratio),
        outputTokens:             Math.round(acc.outputChars / ratio),
        cachedTokens:             0,
        cacheCreationInputTokens: 0,
        ephemeral5mInputTokens:   0,
        ephemeral1hInputTokens:   0,
        reasoningOutputTokens:    0,
        model:                    modelKey,
        serviceTier:              'antigravity-estimate',
        sessionLevel:             true,
        numTurns:                 acc.turns,
        durationMs:               Date.now() - runStartMs,
        costUsd:                  0,
      })
    }

    runStartMs = Date.now()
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
            // fix-list antigravity.ts:152/153 (HIGH, seen 6×): AG calls
            // log.error for non-fatal warnings (model fallback notes, tool
            // diagnostics, etc.). Pushing those as session-terminal `error`
            // killed the run after any informational stderr from AG. Real
            // session failures surface via runPromise.then (done:false) or
            // runPromise.catch — let those drive the terminal event. Surface
            // the log line as a `thought` so it isn't silently dropped.
            if (ac.signal.aborted) throw new Error('cancelled')
            const text = a.map(String).join(' ').trim()
            if (text) push({ type: 'thought', text: `[ag.error] ${text}` })
          },
        },
      },
    )
      .then(({ done }) => {
        pushUsageEvent()
        // AG's runAgent returns done:true ONLY when task_complete was called.
        // done:false covers two distinct states:
        //   (a) acc.turns >= MAX_TURNS_AG → truly out of turns
        //   (b) acc.turns <  MAX_TURNS_AG → model answered cleanly without
        //       calling task_complete (agent.js:60-62 break path)
        // Use lastMessage as summary whenever the model produced output;
        // reserve "max turns reached" for state (a).
        const acc = readAccumulator(ctx)
        const turns = acc?.turns ?? 0
        let summary: string
        if (done) {
          summary = lastMessage
        } else if (turns >= MAX_TURNS_AG) {
          summary = 'max turns reached'
        } else {
          summary = lastMessage
        }
        push({ type: 'done', summary })
      })
      .catch((err: unknown) => {
        pushUsageEvent()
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
        detachAccumulator(ctx)
        terminated = true
        notify?.()
      })

    // fix-list antigravity.ts:207-220 (RED): ac.signal.aborted re-read in finally
    // is a snapshot at finally-entry time, not at the loop-exit decision point.
    // If abort fires between `break outer` (triggered by done/error dequeue) and
    // the finally block, finally sees aborted=true and takes the 5s-grace path
    // even though the loop exited on a normal done/error — not a cancel.
    // Capture abort state at each explicit exit point before entering finally.
    let wasAborted = false
    try {
      outer: while (true) {
        while (pending.length > 0) {
          const e = pending.shift()!
          yield e
          if (e.type === 'done' || e.type === 'error') {
            // Snapshot at this exact point — abort may fire between here and finally.
            wasAborted = ac.signal.aborted
            break outer
          }
        }
        if (terminated) break
        await waitForEvent()
        // Aborted with no queued events — emit cancellation and stop.
        if (ac.signal.aborted && pending.length === 0) {
          wasAborted = true
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          break
        }
      }
    } finally {
      // fix-list antigravity.ts:66 (YELLOW): remove named abort listener so
      // caller's signal does not fire ac.abort() after this run is complete.
      args.signal?.removeEventListener('abort', onAbort)
      // fix-list antigravity.ts:200 (HIGH, seen 2×): runAgent has no
      // AbortSignal — only a logger-callback throw can interrupt it. After
      // cancel, AG may still be in an idle wait (mid LLM HTTP call) with no
      // logger callbacks pending → `await runPromise` would hang and
      // shutdownMcpServers never runs, leaking MCP clients. Race the await
      // against a 5s grace timer when cancelled so cleanup always proceeds.
      // Use wasAborted (captured at loop exit) not ac.signal.aborted (snapshot
      // at finally entry) to avoid spurious 5s-race on normal done/error path.
      if (wasAborted) {
        await Promise.race([
          runPromise.catch(() => {}),
          new Promise<void>((r) => setTimeout(r, 5000)),
        ])
      } else {
        await runPromise.catch(() => {})
      }
      if (mcpData) await ag.shutdownMcpServers(mcpData.clients).catch(() => {})
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}
