import { v4 as uuidv4 } from 'uuid'
import { fileURLToPath } from 'node:url'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  getAdapter,
  type AdapterName,
  type GetAdapterOptions,
  SUPPORTED_ADAPTERS,
  resolveDispatchModel,
  selectRouteType,
  type AgentEvent,
  type BurnRouteType,
  type ModelEffort,
  type RoutePreference,
  type SubagentSpec,
} from '@sanchaymittal/cnk-adapters'
import {
  appendEvent,
  deregisterAborter,
  registerAborter,
  type StoredEvent,
} from '@sanchaymittal/cnk-storage'
import { spawnSubagent } from '../daemon/spawn-subagent.js'
import {
  buildTerminalEnvelope,
  createTransientSubs,
  emit,
  FREE_TIER_SERVICE_TIERS,
  getPidStore,
  getSeqStore,
  type BurnCostEstimate,
  type NotifyTarget,
  type ParentContext,
  type TokenUsage,
} from '@sanchaymittal/cnk-event'
import type { SkillManifestEntry } from '../harness/skills.js'
import { homeCnk, writePrivateFileSync, ensurePrivateDirSync } from '@sanchaymittal/cnk-runtime'
import { buildEffectiveSpec } from './build-spec.js'

/**
 * Fallback model string used in terminal envelopes when `resolvedModel` is
 * unavailable (e.g. worktree-setup failure before model resolution). Update
 * this constant if the default model changes; don't scatter the literal.
 */
const FALLBACK_MODEL_STRING = 'claude-sonnet-4-6'

export interface DispatchInput {
  intent: string
  agent: AdapterName
  parentAgent?: AdapterName
  routePreference?: RoutePreference
  model?: string
  effort?: ModelEffort
  cwd?: string
  /**
   * Permission mode forwarded to claude-code, opencode, and mimo adapters.
   * Default: 'bypassPermissions' (current hardcoded posture — no regression).
   */
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  /**
   * Sandbox mode forwarded to the codex adapter.
   * Default: 'workspace-write' (current hardcoded posture — no regression).
   */
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  retryPolicy?: {
    maxRetries: number
  }
  worktreeBase?: string
  /** Test-only — forwarded to adapter factory for the mock backend. */
  _adapterOptions?: GetAdapterOptions
  /** Per-dispatch transient subscriptions; spec §4.3. */
  notify?: NotifyTarget[]
  /** Opaque object echoed back into terminal envelope; spec §3.2. */
  parentContext?: ParentContext
  /** Compact list of parent skills for adapter-native access + terminal metadata. */
  skillManifest?: SkillManifestEntry[]
  /** Caller-supplied SubagentSpec; merged over daemon defaults by buildEffectiveSpec. */
  spec?: SubagentSpec
  /**
   * Internal — pre-supplied subagentId. Used by `cnk run-subagent` (the
   * out-of-process pump child) so the daemon's dispatchHandler can return
   * the id to the caller before the child has even started.
   */
  _subagentId?: string
  /**
   * Internal — skip subagent_started event + createTransientSubs. Set by
   * daemon when it has already done setup before spawning child.
   */
  _skipSetup?: boolean
  /**
   * Internal — out-of-process worker waits for this file before starting the
   * adapter pump. The daemon creates it only after pid persistence succeeds.
   */
  _startGatePath?: string
}

export interface DispatchOutput {
  subagentId: string
  /** Internal — pump completion promise. Used by `cnk run-subagent` to await
   * terminal before exiting child process. Caller normally ignores. */
  _pumpPromise?: Promise<void>
}

export interface SpawnRunnerOptions {
  /** Path to compiled cli.js. Defaults to env CNK_CLI_PATH or computed from import.meta.url. */
  cliPath?: string
}

function workerStartGatePath(subagentId: string): string {
  return join(homeCnk(), 'worker-gates', `${subagentId}.ready`)
}

function workerPayloadPath(subagentId: string): string {
  return join(homeCnk(), 'worker-payloads', `${subagentId}.json`)
}

function openWorkerStartGate(path: string): void {
  writePrivateFileSync(path, 'ready\n')
}

function cleanupWorkerStartGate(path: string): void {
  rmSync(path, { force: true })
}

function cleanupWorkerPayload(path: string): void {
  rmSync(path, { force: true })
}

/**
 * Module-level set of subagent IDs for which a terminal event has already been
 * written. Prevents double-terminal when cancel() races with the adapter's own
 * abort-path terminal event. Single-threaded JS: Set.has + Set.add is atomic.
 *
 * fix-list dispatch.ts:43 (HIGH, seen 5×): cap the set size so a long-lived
 * MCP server doesn't accumulate one entry per ever-dispatched subagent
 * forever. Subagent UUIDs are not reused, so FIFO eviction is safe — once
 * a terminal is in the JSONL, the cancel race window is closed for that id.
 */
const _terminalEmitted = new Set<string>()
const _TERMINAL_EMITTED_CAP = 10_000

/** Used by cancel.ts to check before writing its synthetic terminal. */
export function _hasTerminalEmitted(subagentId: string): boolean {
  return _terminalEmitted.has(subagentId)
}

/** Used by cancel.ts to claim the terminal slot before writing. */
export function _markTerminalEmitted(subagentId: string): void {
  _terminalEmitted.add(subagentId)
  if (_terminalEmitted.size > _TERMINAL_EMITTED_CAP) {
    // race-28 L59-66: snapshot keys BEFORE delete loop — iterator position
    // after delete() is implementation-defined and may skip entries.
    const toEvict = Array.from(_terminalEmitted).slice(
      0,
      _terminalEmitted.size - _TERMINAL_EMITTED_CAP,
    )
    for (const id of toEvict) {
      _terminalEmitted.delete(id)
    }
  }
}

/** Test-only: current size of the terminal-emitted set. */
export function _terminalEmittedSizeForTests(): number {
  return _terminalEmitted.size
}

/** Test-only: cap exposed for assertions. */
export const _TERMINAL_EMITTED_CAP_FOR_TESTS = _TERMINAL_EMITTED_CAP

/**
 * Used by cancel.ts ONLY when its appendEvent throws — rolls back the slot
 * claim so the dispatch pump can write its own terminal. Do not call from
 * non-rollback paths or H7 single-terminal invariant breaks.
 */
export function _unmarkTerminalEmittedForCancelRollback(
  subagentId: string,
): void {
  _terminalEmitted.delete(subagentId)
}

/** Test-only: reset terminal-emitted state between tests. */
export function _resetTerminalEmittedForTests(): void {
  _terminalEmitted.clear()
}

/**
 * Real-spend signal accumulated from `usage` events alongside tokenUsage.
 * `costUsd` is the adapter-reported real cost (0 if unreported or free);
 * `serviceTier` discriminates free tiers (e.g. 'free-oauth') from paid tiers
 * that simply don't expose pricing — see FREE_TIER_SERVICE_TIERS.
 */
interface CostInfo {
  costUsd: number
  serviceTier: string | undefined
}

function costActualFromCostInfo(cost: CostInfo): { costActual?: BurnCostEstimate; costActualIsFree?: boolean } {
  if (cost.costUsd > 0) {
    return { costActual: { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0, total: cost.costUsd } }
  }
  const isFree = cost.serviceTier !== undefined && FREE_TIER_SERVICE_TIERS.includes(cost.serviceTier)
  return { costActualIsFree: isFree }
}

async function emitTerminalEnvelope(
  subagentId: string,
  agent: string,
  model: string,
  effort: ModelEffort | undefined,
  routeType: BurnRouteType,
  terminalEvent: Extract<AgentEvent, { type: 'done' | 'error' | 'agent_init_failed' }>,
  tokenUsage: TokenUsage,
  startedAt: number,
  parentContext: ParentContext | undefined,
  skillManifest: SkillManifestEntry[] | undefined,
  costInfo: CostInfo = { costUsd: 0, serviceTier: undefined },
): Promise<void> {
  const env = buildTerminalEnvelope({
    subagentId,
    agent,
    model,
    effort,
    routeType,
    terminalEvent,
    tokenUsage,
    wallMs: Date.now() - startedAt,
    parentContext: parentContext ?? {},
    skillManifest,
    sequence: await getSeqStore().nextSubjectSeq(subagentId),
    ...costActualFromCostInfo(costInfo),
  })
  try {
    await emit(env)
  } catch (err) {
    console.error('event-protocol emit failed', err)
  }
}

async function emitOutOfProcessSetupFailure(
  subagentId: string,
  input: DispatchInput,
  resolvedModel: string | undefined,
  routeType: BurnRouteType,
  startedAt: number,
  err: unknown,
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err)
  const tokenUsage: TokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
  }
  try {
    appendEvent(subagentId, {
      type: 'error',
      kind: 'unknown',
      message,
      retryable: false,
    })
    await emitTerminalEnvelope(
      subagentId,
      input.agent,
      resolvedModel ?? input.model ?? 'claude-sonnet-4-6',
      input.effort,
      routeType,
      { type: 'error', kind: 'unknown', message, retryable: false },
      tokenUsage,
      startedAt,
      input.parentContext,
      input.skillManifest,
    )
  } catch (setupErr) {
    console.error(
      'dispatch out-of-process setup failed to append terminal error event',
      err,
      setupErr,
    )
  }
}

/**
 * Spawn a subagent. Returns immediately with an id. The adapter runs in a
 * detached promise; events stream into the JSONL store. Terminal delivery is
 * via the caller's registered notify[] target (zero-token-burn push).
 * `tail` is for human/CLI debugging only — callers must not poll via tail.
 */
export function dispatch(
  input: DispatchInput,
  onProgress?: (stored: StoredEvent) => void,
): DispatchOutput {
  if (!input.intent) {
    throw new Error('intent is required')
  }
  if (!SUPPORTED_ADAPTERS.includes(input.agent)) {
    throw new Error(
      `unsupported agent: ${input.agent}. Supported: ${SUPPORTED_ADAPTERS.join(', ')}`,
    )
  }

  const subagentId = input._subagentId ?? uuidv4()
  const resolvedModel = resolveDispatchModel(input)
  const routeType = selectRouteType({
    agent: input.agent,
    parentAgent: input.parentAgent,
    routePreference: input.routePreference,
  }).routeType
  // Top-level permissionMode/sandboxMode win over _adapterOptions fields.
  const adapterOpts: GetAdapterOptions = {
    ...(input._adapterOptions ?? {}),
    ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
    ...(input.sandboxMode !== undefined ? { sandboxMode: input.sandboxMode } : {}),
  }
  const adapter = getAdapter(input.agent, adapterOpts)
  const ac = new AbortController()

  // H3: wrap registerAborter + first appendEvent together so a failure in
  // appendEvent (ENOSPC, EPERM, mkdirSync failure) doesn't leave a stale
  // aborter in the map. Deregister on any throw, then re-throw.
  // C1 — daemon may have already done setup (subagent_started, transient
  // subs) before spawning this child. _skipSetup elides the duplicate work.
  try {
    registerAborter(subagentId, ac)
    if (!input._skipSetup) {
      appendEvent(subagentId, {
        type: 'subagent_started',
        agent: input.agent,
        model: resolvedModel,
        routeType,
        cwd: input.cwd ?? process.cwd(),
        intent: input.intent,
        ...(input.skillManifest && input.skillManifest.length > 0 ? { skillManifest: input.skillManifest } : {}),
        ...(input.parentContext ? { parentContext: input.parentContext } : {}),
      })
    }
  } catch (err) {
    deregisterAborter(subagentId)
    throw err
  }

  // Setup transient subs BEFORE the detached pump starts so the first emit
  // sees them in the projection. createTransientSubs is async (each row is
  // an appendAndSync to subs.jsonl); we capture the promise and await it
  // inside the pump before any event is yielded. If it fails, the pump
  // synthesizes a terminal error event so the caller is not stranded.
  const subsReady = !input._skipSetup && input.notify !== undefined && input.notify.length > 0
    ? createTransientSubs(subagentId, input.notify)
    : Promise.resolve()

  // Detached pump. Errors are surfaced as terminal `error` events in the JSONL.
  // C1 — capture the pump as a promise so `cnk run-subagent` (the out-of-
  // process child) can await terminal before exiting. In-process callers
  // ignore this field.
  const pumpPromise = (async () => {
    const startedAt = Date.now()
    const tokenUsage: TokenUsage = {
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0,
    }
    const costInfo: CostInfo = { costUsd: 0, serviceTier: undefined }
    // Block on transient-sub creation BEFORE pumping events so the first
    // terminal emit fan-out sees the row in the projection.
    await subsReady

    let worktreePath: string | undefined
    const originalCwd = input.cwd ?? process.cwd()
    let gitRoot: string | null = null

    // Helper to sleep with abort support
    const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('cancelled'))
        const onAbort = () => {
          clearTimeout(timer)
          reject(new Error('cancelled'))
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, ms)
        signal?.addEventListener('abort', onAbort)
      })
    }

    try {
      if (input.worktreeBase) {
        try {
          // execFileSync with array args avoids shell-injection via JSON.stringify in template literals.
          gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: originalCwd, encoding: 'utf8' }).trim()
          worktreePath = join(homeCnk(), 'worktrees', subagentId)
          ensurePrivateDirSync(join(homeCnk(), 'worktrees'))
          execFileSync('git', ['worktree', 'add', worktreePath, input.worktreeBase], { cwd: gitRoot, stdio: 'pipe' })
        } catch (err: any) {
          const msg = `Git worktree setup failed: ${err.message || String(err)}`
          console.error(msg)
          if (!_terminalEmitted.has(subagentId)) {
            _markTerminalEmitted(subagentId)
            appendEvent(subagentId, {
              type: 'error',
              kind: 'unknown',
              message: msg,
              retryable: false,
            })
            await emitTerminalEnvelope(
              subagentId,
              input.agent,
              resolvedModel ?? input.model ?? FALLBACK_MODEL_STRING,
              input.effort,
              routeType,
              { type: 'error', kind: 'unknown', message: msg, retryable: false },
              tokenUsage,
              startedAt,
              input.parentContext,
              input.skillManifest,
            )
          }
          return
        }
      }

      const runCwd = worktreePath ?? originalCwd
      // Construct the SubagentSpec the daemon passes to adapter.start() so
      // adapter config-fidelity (persona/projectContext/confinement/cost)
      // activates end-to-end. Built once; reused across retry attempts.
      const effectiveSpec = buildEffectiveSpec(input, runCwd, worktreePath !== undefined, resolvedModel)
      const maxRetries = input.retryPolicy?.maxRetries ?? 0
      let attempt = 0

      while (true) {
        if (_terminalEmitted.has(subagentId) || ac.signal.aborted) {
          break
        }

        // H-retry: reset token accumulator each attempt so the terminal
        // envelope reports only the tokens from the terminating attempt,
        // not a cumulative sum across all failed retries.
        tokenUsage.inputTokens = 0
        tokenUsage.outputTokens = 0
        tokenUsage.cacheReadTokens = 0
        tokenUsage.cacheCreate5m = 0
        tokenUsage.cacheCreate1h = 0
        costInfo.costUsd = 0
        costInfo.serviceTier = undefined

        let retryDelayMs = 0
        let shouldRetry = false

        try {
          for await (const evt of adapter.start({
            intent: input.intent,
            model: resolvedModel,
            cwd: runCwd,
            signal: ac.signal,
            skillManifest: input.skillManifest,
            spec: effectiveSpec,
          })) {
            if (_terminalEmitted.has(subagentId) || ac.signal.aborted) {
              break
            }
            if (evt.type === 'usage') {
              tokenUsage.inputTokens += evt.inputTokens ?? 0
              tokenUsage.outputTokens += evt.outputTokens ?? 0
              tokenUsage.cacheReadTokens += evt.cachedTokens ?? 0
              tokenUsage.cacheCreate5m += evt.ephemeral5mInputTokens ?? 0
              tokenUsage.cacheCreate1h += evt.ephemeral1hInputTokens ?? 0
              costInfo.costUsd += evt.costUsd ?? 0
              if (evt.serviceTier !== undefined) costInfo.serviceTier = evt.serviceTier
            }
            if (evt.type === 'done' || evt.type === 'error' || evt.type === 'agent_init_failed') {
              if (evt.type === 'error' && evt.retryable && attempt < maxRetries) {
                attempt++
                shouldRetry = true
                retryDelayMs = evt.retryAfterMs ?? 1000
                
                try {
                  const stored = appendEvent(subagentId, {
                    type: 'message',
                    text: `[cnk] Attempt ${attempt} failed with retryable error: ${evt.message}. Retrying in ${retryDelayMs}ms...`,
                  })
                  if (onProgress) {
                    try {
                      onProgress(stored)
                    } catch {
                      // never throw out of the pump
                    }
                  }
                } catch (appendErr) {
                  console.error('Failed to log retry message event', appendErr)
                }
                break // Break out of generator loop to trigger retry
              }

              // H7: exactly one terminal per subagent — cancel() may have already written one.
              // race-28 L154-155: mark AFTER appendEvent succeeds; rollback on throw so
              // tail is not stranded (mark=true but no terminal in JSONL).
              _markTerminalEmitted(subagentId)
              let stored: ReturnType<typeof appendEvent>
              try {
                stored = appendEvent(subagentId, evt)
              } catch (appendErr: unknown) {
                // Rollback: terminal never reached JSONL — allow pump error-path to retry.
                _unmarkTerminalEmittedForCancelRollback(subagentId)
                throw appendErr
              }
              if (onProgress) {
                try {
                  onProgress(stored)
                } catch {
                  // never throw out of the pump
                }
              }
              await emitTerminalEnvelope(subagentId, input.agent, resolvedModel ?? input.model ?? 'claude-sonnet-4-6', input.effort, routeType, evt, tokenUsage, startedAt, input.parentContext, input.skillManifest, costInfo)
              break
            }
            let stored: ReturnType<typeof appendEvent>
            try {
              stored = appendEvent(subagentId, evt)
            } catch (appendErr: unknown) {
              // race-28 L165: log dropped non-terminal event so operator can diagnose.
              console.error(
                'dispatch pump: non-terminal appendEvent failed, event dropped',
                { subagentId, eventType: evt.type },
                appendErr,
              )
              // Continue pumping — do not kill the pump for a non-terminal drop.
              continue
            }
            if (onProgress) {
              try {
                onProgress(stored)
              } catch {
                // never throw out of the pump
              }
            }
          }
        } catch (err: unknown) {
          try {
            // H7: skip if cancel() already wrote the terminal event.
            if (!_terminalEmitted.has(subagentId)) {
              _markTerminalEmitted(subagentId)
              appendEvent(subagentId, {
                type: 'error',
                kind: 'unknown',
                message: err instanceof Error ? err.message : String(err),
                retryable: false,
              })
              await emitTerminalEnvelope(subagentId, input.agent, resolvedModel ?? input.model ?? 'claude-sonnet-4-6', input.effort, routeType, { type: 'error', kind: 'unknown', message: err instanceof Error ? err.message : String(err), retryable: false }, tokenUsage, startedAt, input.parentContext, input.skillManifest)
            }
          } catch (appendErr: unknown) {
            console.error(
              'dispatch detached pump failed to append terminal error event',
              err,
              appendErr,
            )
          }
          break // Stop retry loop on uncaught generator exception
        }

        if (shouldRetry) {
          try {
            await sleep(retryDelayMs, ac.signal)
          } catch {
            break // Signal aborted during sleep
          }
        } else {
          break
        }
      }
    } finally {
      deregisterAborter(subagentId)
      if (worktreePath && gitRoot) {
        try {
          // execFileSync with array args avoids shell-injection via JSON.stringify.
          execFileSync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: gitRoot, stdio: 'pipe' })
        } catch (err: any) {
          console.error(`Failed to clean up git worktree at ${worktreePath}:`, err)
        }
      }
    }
  })()
  // Suppress unhandled-rejection — pump's inner try/catch already writes a
  // terminal error event for every reachable failure. Reaching this catch
  // means an unexpected throw escaped the inner handler (programmer bug);
  // log to stderr so it surfaces instead of silently disappearing.
  pumpPromise.catch((err: unknown) => {
    console.error('dispatch detached pump escaped inner catch', err)
  })

  return { subagentId, _pumpPromise: pumpPromise }
}

/**
 * Daemon-side out-of-process dispatch. Performs trust-boundary setup
 * (started event + transient subs) in the daemon, then spawns a detached
 * child to run the adapter pump. Returns the subagentId immediately; the
 * child writes JSONL events asynchronously.
 */
export async function dispatchOutOfProcess(
  input: DispatchInput,
  opts: SpawnRunnerOptions = {},
): Promise<DispatchOutput> {
  const subagentId = uuidv4()
  const resolvedModel = resolveDispatchModel(input)
  const routeType = selectRouteType({
    agent: input.agent,
    parentAgent: input.parentAgent,
    routePreference: input.routePreference,
  }).routeType
  const startedAt = Date.now()

  // Setup: subagent_started + transient subs run in the daemon BEFORE the
  // child spawns so:
  //   (a) the caller can immediately observe a non-empty JSONL via tail.
  //   (b) cancel-immediately races see at least one event before terminal.
  appendEvent(subagentId, {
    type: 'subagent_started',
    agent: input.agent,
    model: resolvedModel,
    routeType,
    cwd: input.cwd ?? process.cwd(),
    intent: input.intent,
    ...(input.skillManifest && input.skillManifest.length > 0 ? { skillManifest: input.skillManifest } : {}),
    ...(input.parentContext ? { parentContext: input.parentContext } : {}),
  })
  try {
    if (input.notify !== undefined && input.notify.length > 0) {
      await createTransientSubs(subagentId, input.notify)
    }
  } catch (err) {
    await emitOutOfProcessSetupFailure(subagentId, input, resolvedModel, routeType, startedAt, err)
    throw err
  }

  // Spawn detached child. Child does its own pump + writes JSONL + emits CE
  // terminal envelope.
  const childPayload: DispatchInput = {
    ...input,
    model: resolvedModel,
    _subagentId: subagentId,
    _skipSetup: true,
    _startGatePath: workerStartGatePath(subagentId),
    notify: undefined, // already created above; child must not duplicate
  }
  const payloadPath = workerPayloadPath(subagentId)
  writePrivateFileSync(payloadPath, JSON.stringify(childPayload))
  const cliPath = opts.cliPath
    ?? process.env.CNK_CLI_PATH
    ?? fileURLToPath(new URL('../cli.js', import.meta.url))
  let child: ReturnType<typeof spawnSubagent> | null = null
  try {
    child = spawnSubagent('bun', [cliPath, 'run-subagent', '--json-file', payloadPath], {
      stdio: 'ignore',
      env: { ...process.env },
    })
    if (!child.pid) {
      throw new Error('failed to spawn run-subagent child (no pid)')
    }
    await getPidStore().record(subagentId, child.pid, input.agent)
    openWorkerStartGate(childPayload._startGatePath!)
    child.unref()
  } catch (err) {
    cleanupWorkerStartGate(childPayload._startGatePath!)
    cleanupWorkerPayload(payloadPath)
    if (child?.pid) {
      try { child.kill('SIGTERM') } catch { /* best-effort cleanup */ }
    }
    await emitOutOfProcessSetupFailure(subagentId, input, resolvedModel, routeType, startedAt, err)
    throw err
  }

  return { subagentId }
}
