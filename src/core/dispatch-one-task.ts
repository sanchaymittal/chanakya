import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { execFileSync } from 'node:child_process'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { currentRepoUrlPrefix } from '../runtime/git-utils'
import { ToolRegistry } from '../runtime/tool-registry'
import { ChanakayMCPServer } from '../runtime/mcp-server'
import { selectAgent } from '../agents/catalog'
import { getAdapter, SDK_ONLY_ADAPTERS } from '../agents/adapters'
import type { AgentAdapter } from '../agents/adapter'
import { deriveToolKind } from '../agents/adapter'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { Effort, IntentCategory, PublishMode, SelectionConstraints } from '../types/task'

/**
 * Recover an existing PR URL from createPR-fail signals.
 * When `gh pr create` errors with "a pull request for branch X already exists" the
 * existing PR URL is in stderr. Scope the regex to THIS repo so foreign URLs in
 * test fixtures or worker logs don't leak through.
 */
export function extractRepoPrUrl(sandboxRoot: string, ...sources: Array<string | undefined | null>): string | undefined {
  const prefix = currentRepoUrlPrefix(sandboxRoot)
  if (!prefix) return undefined
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\d+`)
  for (const s of sources) {
    if (!s) continue
    const m = s.match(re)
    if (m) return m[0]
  }
  return undefined
}

/** Load ~/.chanakya/config.json, silently returning {} on missing / malformed file. */
export async function loadChanakyaConfig(): Promise<Record<string, unknown>> {
  const home = process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
  try {
    const raw = await fs.readFile(path.join(home, 'config.json'), 'utf-8')
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

export interface DispatchOneTaskInput {
  runId: string
  taskId: string
  name: string
  intent: string
  agentType: string
  baseBranch: string
  model?: string
  /** Token-budget tier passed to the effort scorer; defaults to 'medium' when absent. */
  effort?: Effort
  /** Bench category passed to selectModel (separate from the free-text `intent`). */
  intentCategory?: IntentCategory
  /** Price ceilings / context-window minimums forwarded to selectModel. */
  constraints?: SelectionConstraints
  /** Whether chanakya should publish task output as a PR or keep it ephemeral. */
  publishMode?: PublishMode
  keepSandbox?: boolean
  /**
   * Per-tool-call timeout in milliseconds. When defined, takes priority over the
   * CHANAKYA_TOOL_CALL_TIMEOUT_MS env var. Use this field for programmatic multi-dispatch
   * callers so each dispatchOneTask call gets its own timeout independent of process.env.
   */
  toolCallTimeoutMs?: number
  /**
   * Per-tool override map (tool name → timeout in seconds). Keys are tool names as emitted
   * in `tool_call` events (e.g. "Bash", "WebSearch"). When a tool_call arrives and the tool
   * name is present in this map, its value overrides `toolCallTimeoutMs` for that specific
   * call. Falls back to `toolCallTimeoutMs` (or the env default) for unmapped tools.
   *
   * Env fallback: CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES (same JSON shape, values in seconds).
   *
   * Passing `{}` (empty object) disables env-based overrides for this dispatch — the field is
   * non-nullish so env fallback is skipped. Pass `undefined` (or omit the field) to fall back
   * to CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES env var.
   */
  toolCallTimeoutOverrides?: Record<string, number>
  /**
   * External cancel signal. When aborted (e.g. via `RunCoordinator.cancel()`),
   * dispatchOneTask aborts the local AbortController and invokes
   * `adapter.cancel()` so the active SDK call / subprocess terminates promptly.
   * Idempotent — already-aborted signals trigger an immediate cancel before
   * the iterator yields anything.
   */
  signal?: AbortSignal
  // Coordination tools (optional)
  bus?: RunBus
  graph?: TaskGraph
  _sandboxFactory?: typeof Sandbox.create
  _selectAgent?: typeof selectAgent
  _sessionFactory?: (runId: string, taskId: string, bus?: RunBus) => Session
  /** Injection hook for adapter factory — allows tests to mock the adapter. */
  _adapterFactory?: (name: string, options: Record<string, unknown>) => AgentAdapter
  /** Injection hook for MCP server — allows tests to mock the server. */
  _mcpServerFactory?: (toolset: ReturnType<typeof ToolRegistry.assemble>, session: Session) => { start(): Promise<{ url: string }>; stop(): Promise<void> }
}

export interface DispatchOneTaskResult {
  taskId: string
  status: 'success' | 'failure'
  prUrl?: string
  diff: string
  summary: string
  artifacts: string[]
  error?: string
  _sandbox?: Sandbox
  /** Ordered record of every agent attempt made during this dispatch. */
  decisionChain?: Array<{ agent: string; model: string; reason: string }>
}

function shouldCreatePr(publishMode: PublishMode | undefined): boolean {
  return publishMode !== 'none'
}

const MAX_ATTEMPTS = 3

/**
 * Default per-attempt agent init timeout in ms. Fires when an adapter has not
 * yielded `agent_init_ok` within this window — distinct from the post-init
 * idle watchdog. Overridable via CHANAKYA_AGENT_INIT_TIMEOUT_MS env var.
 */
const AGENT_INIT_TIMEOUT_MS = 30_000

/**
 * Per-attempt idle watchdog threshold in ms.
 * Defaults to 120_000 (2 min) but is overridable via CHANAKYA_AGENT_IDLE_TIMEOUT_MS env var.
 */
function getIdleTimeoutMs(): number {
  const raw = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
  if (raw) {
    const parsed = parseInt(raw, 10)
    if (isFinite(parsed) && parsed > 0) return parsed
  }
  return 120_000
}

/**
 * Per-attempt init timeout. Defaults to AGENT_INIT_TIMEOUT_MS, overridable
 * via CHANAKYA_AGENT_INIT_TIMEOUT_MS env var.
 */
function getInitTimeoutMs(): number {
  const raw = process.env.CHANAKYA_AGENT_INIT_TIMEOUT_MS
  if (raw) {
    const parsed = parseInt(raw, 10)
    if (isFinite(parsed) && parsed > 0) return parsed
  }
  return AGENT_INIT_TIMEOUT_MS
}

/**
 * Per-tool-call timeout in ms. Started on each tool_call event and cleared on
 * the matching tool_result. If a tool_call has no matching tool_result within
 * this window the run is aborted with reason "tool call exceeded timeout".
 *
 * Defaults to 60_000 (60s); overridable via CHANAKYA_TOOL_CALL_TIMEOUT_MS env var
 * (the CLI flag --tool-call-timeout=<seconds> sets the same env var).
 *
 * When DispatchOneTaskInput.toolCallTimeoutMs is provided it takes priority over
 * this env lookup — use the field for programmatic callers that want per-dispatch
 * isolation from process.env.
 *
 * Rationale: ~2.5% of real runs stall mid tool_call — the worker invoked a tool
 * but never received the matching tool_result. The idle watchdog (silence-based)
 * does not catch this because the connection stays open while a slow tool runs.
 */
function getToolCallTimeoutMs(): number {
  const raw = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
  if (raw) {
    const parsed = parseInt(raw, 10)
    if (isFinite(parsed) && parsed > 0) return parsed
  }
  return 60_000
}

/**
 * Parse CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES env var.
 * Expected shape: JSON map of tool-name → seconds (e.g. `{"Bash":300,"WebSearch":120}`).
 * Returns an empty object on missing / malformed input (loud parse errors are surfaced
 * at the CLI layer where the flag value is validated).
 */
function getToolCallTimeoutOverridesFromEnv(): Record<string, number> {
  const raw = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, number>
    }
  } catch {
    // Invalid JSON — silently ignore env value; CLI layer validates before setting.
  }
  return {}
}

/**
 * Resolve the effective timeout (ms) for a given tool name.
 * Checks the override map (input field first, then env fallback), converting the
 * seconds value to ms. Falls back to the base `toolCallTimeoutMs` when no override
 * is found.
 */
function resolveToolCallTimeoutMs(
  toolName: string,
  baseTimeoutMs: number,
  inputOverrides: Record<string, number> | undefined,
): number {
  // Input field takes priority over env var.
  const overrides = inputOverrides ?? getToolCallTimeoutOverridesFromEnv()
  const overrideSeconds = overrides[toolName]
  if (typeof overrideSeconds === 'number' && isFinite(overrideSeconds) && overrideSeconds > 0) {
    return Math.round(overrideSeconds * 1000)
  }
  return baseTimeoutMs
}

export async function dispatchOneTask(input: DispatchOneTaskInput): Promise<DispatchOneTaskResult> {
  const { runId, taskId, name, intent, agentType, baseBranch, model } = input
  const sandboxCreate = input._sandboxFactory ?? Sandbox.create
  const _selectAgentFn = input._selectAgent ?? selectAgent
  const sessionFactory = input._sessionFactory ?? ((r, t, b) => new Session(r, t, b))

  const decisionChain: Array<{ agent: string; model: string; reason: string }> = []
  const excludeAgents: string[] = []
  let lastFailureSummary = ''
  let lastSession: Session | undefined
  const createPr = shouldCreatePr(input.publishMode)

  // Load user config once; fall back to {} when the file is absent or malformed.
  const chanakyaConfig = await loadChanakyaConfig()

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // Short-circuit retries if the caller has cancelled. Without this, every
    // subsequent attempt would re-trigger `adapter.cancel()` on the
    // already-aborted external signal and waste a retry slot.
    if (input.signal?.aborted) {
      lastFailureSummary = lastFailureSummary || 'cancelled by caller'
      break
    }
    // Create a fresh sandbox for each attempt. Include attempt number to avoid branch collisions
    // when the same (runId, taskId) pair is retried.
    const attemptTaskId = attempt === 1 ? taskId : `${taskId}-a${attempt}`
    // Construct the session before the sandbox so a sandbox-creation failure
    // still has a session on which to fire markFailed at the exhausted-attempts return.
    const session = sessionFactory(runId, taskId, input.bus)
    lastSession = session
    let sandbox: Sandbox
    try {
      sandbox = await sandboxCreate(runId, attemptTaskId, baseBranch)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      lastFailureSummary = `Failed to create sandbox on attempt ${attempt}: ${msg}`
      break
    }
    const toolset = input.bus && input.graph
      ? ToolRegistry.assembleWithCoordination(sandbox, session, input.bus, input.graph, runId)
      : ToolRegistry.assemble(sandbox, session)

    let agent: Awaited<ReturnType<typeof selectAgent>> | null = null
    if (SDK_ONLY_ADAPTERS.includes(agentType)) {
      // SDK-only adapter (e.g. codex): selectAgent's catalog has no entry, so
      // it would throw "Unknown agent type". Skip it and construct the agent
      // record directly. Empty `model` is fine — `effectiveModel` further down
      // falls back to `adapter.supportedModels()[0]`.
      agent = { name: agentType, model: model ?? '' }
    } else {
      try {
        agent = await _selectAgentFn(agentType, model, {
          // Bench scorer keys off intent category, not the free-text brief.
          intent: input.intentCategory ?? 'coding',
          effort: input.effort ?? 'medium',
          constraints: input.constraints,
          config: chanakyaConfig,
          benchProvider: {
            name: 'mock',
            fetchBenches: async () => [],
            listCategories: async () => [],
          },
          excludeAgents: [...excludeAgents],
          // Pass pin info so selectAgent can skip cache when a pin is active
          isPinned: agentType !== 'auto',
        })
      } catch (err) {
        // selectAgent threw (e.g. unknown-intent blocker, no agents left) — record failure and stop
        const msg = err instanceof Error ? err.message : String(err)
        lastFailureSummary = msg
        decisionChain.push({ agent: '(unknown)', model: '', reason: `attempt ${attempt}: selectAgent threw: ${msg}` })
        await sandbox.remove().catch(() => {})
        break
      }
    }

    const decision = {
      agent: agent?.name ?? agentType,
      model: agent?.model ?? (model ?? ''),
      reason: `attempt ${attempt} (sdk)`,
    }
    decisionChain.push(decision)
    if (input.bus) {
      input.bus.emitTask('task:decision', taskId, {
        attempt,
        agent: decision.agent,
        model: decision.model,
        effort: input.effort ?? 'medium',
        intentCategory: input.intentCategory ?? 'coding',
        constraints: input.constraints ?? null,
        worktree_root: sandbox.root,
        worktree_branch: sandbox.branch,
      })
    }
    // C1: Route the same payload to JSONL so the watcher can see it on disk.
    session.append('task:decision', {
      taskId,
      attempt,
      agent: decision.agent,
      model: decision.model,
      effort: input.effort ?? 'medium',
      intentCategory: input.intentCategory ?? 'coding',
      constraints: input.constraints ?? null,
      worktree_root: sandbox.root,
      worktree_branch: sandbox.branch,
    })

    // SDK-tier adapter branch
    const adapterFactory = input._adapterFactory ?? getAdapter
      const adapter = adapterFactory(agent?.name ?? agentType, {
        port: 4096 + (parseInt(taskId.slice(0, 4), 16) % 1000),
        password: process.env.OPENCODE_SERVER_PASSWORD,
      })
      const mcpServerFactory = input._mcpServerFactory
      let mcpUrl: string | undefined
      let mcpServer: { start(): Promise<{ url: string }>; stop(): Promise<void> } | undefined

      if (mcpServerFactory) {
        mcpServer = mcpServerFactory(toolset, session)
      } else {
        mcpServer = new ChanakayMCPServer(toolset, session)
      }
      const { url } = await mcpServer.start()
      mcpUrl = url

      // Resolve effective model BEFORE emitting agent_started so the usage
      // rollup can attribute cost correctly (otherwise totalCostUSD shows 0).
      // Use `||` not `??` — coordinator may pass empty string when no
      // --model was supplied, and the SDK crashes on `undefined.replace`
      // at init when the model id doesn't resolve.
      const effectiveModel = model || adapter.supportedModels()[0] || ''

      // Emit agent_started so parseAttempts in run-aggregator.ts:104 can
      // anchor the attempt window and aggregate token_usage rows. Without
      // this, `chanakya usage` shows attempts:[] and totalCostUSD:0 for
      // every SDK-tier dispatch (the SQLite token_usage row is written but
      // never surfaced to the rollup reader).
      session.append('agent_started', {
        agent: agentType,
        model: effectiveModel,
        mcpUrl: url,
        ts: new Date().toISOString(),
      })

      let summary = ''
      let hasDone = false
      let failureMsg: string | undefined
      const usage = { input: 0, output: 0, cached: 0 }

      try {
        const ac = new AbortController()
        // Wire external cancel signal (e.g. from RunCoordinator.cancel()) into
        // the local AC chain. abort() forwards to ac.abort() and explicitly
        // calls adapter.cancel() so SDK calls / subprocesses terminate even
        // when the iterator is parked on a slow event.
        const externalSignal = input.signal
        const onExternalAbort = () => {
          ac.abort()
          adapter.cancel().catch(() => {})
        }
        if (externalSignal) {
          if (externalSignal.aborted) {
            onExternalAbort()
          } else {
            externalSignal.addEventListener('abort', onExternalAbort, { once: true })
          }
        }
        const idleMs = getIdleTimeoutMs()
        const initTimeoutMs = getInitTimeoutMs()
        // input.toolCallTimeoutMs takes priority over env var — programmatic callers
        // use the field for per-dispatch isolation; CLI single-shot uses env.
        const toolCallTimeoutMs = input.toolCallTimeoutMs ?? getToolCallTimeoutMs()
        let lastActivity = Date.now()
        let initOk = false
        let idleTimer: NodeJS.Timeout | null = null
        let initTimer: NodeJS.Timeout | null = null

        const startIdleTimer = () => {
          if (idleTimer) clearInterval(idleTimer)
          idleTimer = setInterval(() => {
            if (Date.now() - lastActivity > idleMs) {
              ac.abort()
              adapter.cancel().catch(() => {})
              if (idleTimer) clearInterval(idleTimer)
            }
          }, 100)
        }

        const startInitTimer = () => {
          initTimer = setTimeout(() => {
            if (!initOk) {
              ac.abort()
              adapter.cancel().catch(() => {})
              const seconds = Math.round(initTimeoutMs / 1000)
              failureMsg = `init timeout (${seconds}s)`
              // F4: emit `agent_init_failed` (not `agent_error`) for symmetry
              // with the adapter-thrown init failure path below — both routes
              // share the same event-name semantic.
              session.append('agent_init_failed', {
                reason: failureMsg,
                ts: new Date().toISOString(),
              })
              if (idleTimer) clearInterval(idleTimer)
            }
          }, initTimeoutMs)
        }

        // Start init timeout before calling adapter.start()
        startInitTimer()

        // Per-tool-call timers keyed by callId. Started on tool_call, cleared
        // on matching tool_result. Fires `tool_call_timeout` and aborts when
        // a tool_result never arrives.
        const toolTimers = new Map<string, NodeJS.Timeout>()

        try {
          for await (const evt of adapter.start({
            intent,
            model: effectiveModel,
            sandboxRoot: sandbox.root,
            mcpServerUrl: mcpUrl,
            signal: ac.signal,
          })) {
            lastActivity = Date.now()

            // Handle init events
            if (evt.type === 'agent_init_started') {
              session.append('agent_init_started', { ts: new Date().toISOString() })
              continue
            }
            if (evt.type === 'agent_init_ok') {
              // Cancel init timeout, start idle timer
              if (initTimer) clearTimeout(initTimer)
              initOk = true
              startIdleTimer()
              session.append('agent_init_ok', { ts: new Date().toISOString() })
              continue
            }
            if (evt.type === 'agent_init_failed') {
              // Init failed; cancel timers and surface as `agent_init_failed`
              // (not `agent_error`) — symmetric with the timeout path above.
              if (initTimer) clearTimeout(initTimer)
              if (idleTimer) clearInterval(idleTimer)
              failureMsg = `init failed: ${evt.reason}`
              session.append('agent_init_failed', {
                reason: evt.reason,
                ts: new Date().toISOString(),
              })
              break
            }

            if (evt.type === 'tool_call') {
              // Arm the per-tool-call watchdog BEFORE persisting the event so
              // the timer fires even if session.append throws.
              const callId = evt.callId
              const toolName = evt.name
              // Skip the timer entirely when callId is empty. All adapters
              // (gemini/claude/opencode/codex) fall back to `String(x ?? '')`
              // when the SDK omits an id; two empty-id tool_calls in a row
              // would collide in the map and leak the first timer (which would
              // then fire 60s later and abort a healthy run). tool_calls
              // without a stable id can't be tracked individually; the
              // run-level idle watchdog covers them.
              if (callId !== '') {
                // Resolve effective timeout: per-tool override (input field → env fallback) → base default.
                const effectiveTimeoutMs = resolveToolCallTimeoutMs(
                  toolName,
                  toolCallTimeoutMs,
                  input.toolCallTimeoutOverrides,
                )
                const timer = setTimeout(() => {
                  session.append('tool_call_timeout', {
                    callId,
                    tool: toolName,
                    timeoutMs: effectiveTimeoutMs,
                    ts: new Date().toISOString(),
                  })
                  failureMsg = 'tool call exceeded timeout'
                  ac.abort()
                  adapter.cancel().catch(() => {})
                  toolTimers.delete(callId)
                }, effectiveTimeoutMs)
                // Defensive: if the same callId arrives twice (adapter bug or
                // SDK retransmit), clear the previous timer to avoid a leak.
                const prev = toolTimers.get(callId)
                if (prev !== undefined) clearTimeout(prev)
                toolTimers.set(callId, timer)
              }
              session.append('tool_call', {
                tool: evt.name,
                input: evt.args,
                toolKind: evt.toolKind ?? deriveToolKind(evt.name),
                ts: new Date().toISOString(),
              })
            }
            if (evt.type === 'tool_result') {
              const t = toolTimers.get(evt.callId)
              if (t) {
                clearTimeout(t)
                toolTimers.delete(evt.callId)
              }
              session.append('tool_result', { callId: evt.callId, result: evt.result })
            }
            if (evt.type === 'usage') {
              session.append('usage', { input: evt.inputTokens, output: evt.outputTokens, cached: evt.cachedTokens })
              usage.input += evt.inputTokens
              usage.output += evt.outputTokens
              usage.cached += evt.cachedTokens
            }
            if (evt.type === 'done') {
              summary = evt.summary
              hasDone = true
              // Structural detection of turn-budget exhaustion. The antigravity
              // adapter (and any future adapter that signals max-turn exit via
              // a done event) yields the literal `'max turns reached'` summary.
              // Emit a distinct event type so consumers can match by event.type
              // instead of grepping the summary string. Additive: task_complete
              // still fires below via session.markComplete(summary), preserving
              // existing consumer paths.
              if (summary === 'max turns reached') {
                session.append('task_failed_max_turns', {
                  taskId,
                  summary,
                  ts: new Date().toISOString(),
                })
              }
            }
            if (evt.type === 'error') {
              failureMsg = `${evt.kind}: ${evt.message}`
              // Surface the adapter error to the events JSONL so operators
              // can see WHY a run failed without resorting to direct SDK
              // probes. Without this, a silent `state:failed` is the only
              // signal — opaque and undebuggable.
              session.append('agent_error', {
                kind: evt.kind,
                message: evt.message,
                retryable: evt.retryable,
              })
              break
            }
          }
        } finally {
          if (initTimer) clearTimeout(initTimer)
          if (idleTimer) clearInterval(idleTimer)
          // Clear any in-flight per-tool-call timers so they cannot fire
          // after the loop has already exited (success or failure).
          for (const t of toolTimers.values()) clearTimeout(t)
          toolTimers.clear()
          // Detach external-signal listener so we don't leak it on the
          // caller-owned signal once the dispatch returns.
          if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort)
          }
          // Track B: Persist accumulated tokens to SQLite on terminal done/error
          if (usage.input > 0 || usage.output > 0) {
            const { insertTokenUsage } = await import('../memory/sqlite')
            insertTokenUsage(runId, taskId, `sdk:${agentType}`, {
              input_tokens: usage.input,
              output_tokens: usage.output,
              cached_tokens: usage.cached,
            })
          }
        }

        const diff = await sandbox.diffSinceBase().catch(() => '')

        // Race guard: if the per-tool-call timer fires (sets failureMsg +
        // aborts) at the same instant the adapter yields `done`, hasDone=true
        // would otherwise win and short-circuit to a false success. Demand
        // both `hasDone` AND no failure was recorded before claiming success.
        if (hasDone && !failureMsg) {
          session.markComplete(summary)
          if (!createPr) {
            if (!input.keepSandbox) await sandbox.remove().catch(() => {})
            return {
              taskId,
              status: 'success',
              diff,
              summary,
              artifacts: [],
              _sandbox: input.keepSandbox ? sandbox : undefined,
              decisionChain: [...decisionChain, { agent: agent.name, model: agent.model ?? (model ?? ''), reason: 'sdk-tier' }],
            }
          }
          // publish-mode=pr path: commit + push + createPR
          await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
          const diff2 = await sandbox.diffSinceBase().catch(() => '')

          // FIX #1: Verify diff non-empty before gh pr create
          if (!diff2 || diff2.trim().length === 0) {
            lastFailureSummary = 'no commits to push (empty diff)'
            session.markFailed(lastFailureSummary)
            if (!input.keepSandbox) await sandbox.remove().catch(() => {})
            return {
              taskId,
              status: 'failure',
              diff: diff2,
              summary: lastFailureSummary,
              artifacts: [],
              error: lastFailureSummary,
              decisionChain: [...decisionChain, { agent: agent.name, model: agent.model ?? (model ?? ''), reason: 'empty-diff-abort' }],
            }
          }

          // FIX #2: Honor brief-specified branch name (use currentBranch instead of auto-generated)
          const workerBranch = sandbox.currentBranch() ?? sandbox.branch
          let prUrl: string | undefined
          try {
            await sandbox.push(workerBranch)
            prUrl = await sandbox.createPR(
              `chanakya: ${name}`,
              `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${summary}`,
              workerBranch
            )
          } catch (e) {
            const stderr = (e as { stderr?: Buffer | string })?.stderr
            const stderrStr = typeof stderr === 'string' ? stderr : stderr?.toString('utf8')
            prUrl = extractRepoPrUrl(sandbox.root, stderrStr, summary)
          }

          // FIX #3: Don't sandbox.remove() on PR-create failure; preserve worktree on disk for user salvage
          if (prUrl === undefined) {
            // Preserve worktree on disk — do NOT call sandbox.remove() here.
            // Path is logged in the event so the user can locate and inspect the worktree.
            try {
              session.append('worktree_preserved', {
                path: sandbox.root,
                reason: 'pr-creation-failed',
                branch: workerBranch,
              })
            } catch {
              // Tolerate FK constraint failures in test environments without proper DB setup
            }
            session.markFailed('pr-creation-failed')
            return {
              taskId,
              status: 'failure',
              diff: diff2,
              summary: 'failed to create PR',
              artifacts: [],
              error: 'pr-creation-failed',
              _sandbox: input.keepSandbox ? sandbox : undefined,
              decisionChain: [...decisionChain, { agent: agent.name, model: agent.model ?? (model ?? ''), reason: 'pr-creation-failed' }],
            }
          }

          if (!input.keepSandbox) await sandbox.remove().catch(() => {})
          return {
            taskId,
            status: 'success',
            prUrl,
            diff: diff2,
            summary,
            artifacts: [],
            _sandbox: input.keepSandbox ? sandbox : undefined,
            decisionChain: [...decisionChain, { agent: agent.name, model: agent.model ?? (model ?? ''), reason: 'sdk-tier' }],
          }
        }

        // Adapter failed — fall back to next agent on next attempt
        lastFailureSummary = failureMsg ?? 'adapter yielded no done event'
        decisionChain[decisionChain.length - 1].reason += ` (sdk-adapter failed: ${lastFailureSummary})`
        await sandbox.remove().catch(() => {})
        // SDK-only adapters bypass selectAgent — there is no fallback agent
        // for the next attempt to pick, so retrying just runs the same adapter
        // against the same failure. Short-circuit before recording an exclusion
        // that would never be read.
        if (SDK_ONLY_ADAPTERS.includes(agentType)) break
        excludeAgents.push(agent.name)
        continue
      } finally {
        await mcpServer.stop().catch(() => {})
      }
  }

  // All attempts exhausted
  lastSession?.markFailed(lastFailureSummary)
  return {
    taskId,
    status: 'failure',
    diff: '',
    summary: lastFailureSummary,
    artifacts: [],
    error: lastFailureSummary,
    decisionChain,
  }
}

