import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { execFileSync } from 'node:child_process'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { Harness, currentRepoUrlPrefix } from '../runtime/harness'
import { ToolRegistry } from '../runtime/tool-registry'
import { ChanakayMCPServer } from '../runtime/mcp-server'
import { selectAgent } from '../agents/catalog'
import { getAdapter } from '../agents/adapters'
import type { AgentAdapter } from '../agents/adapter'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { Effort, IntentCategory, PublishMode, SelectionConstraints } from '../types/task'

/** Regex matching conventional feature branch prefixes (used by detectWorkerBranch / M.13). */
export const FEATURE_BRANCH_RE = /^(feat|fix|chore|test|docs|refactor|revert|perf|style|build|ci)\//

/**
 * M.22 — Broader conventional-branch regex used by _trySalvage.
 * Matches any conventional-commit prefix so we know the worker created a real feature branch.
 * The UUID auto-branch (chanakya/<uuid>/<uuid>) and any non-conventional branch are refused.
 */
const SALVAGE_BRANCH_RE = /^(feat|fix|chore|test|docs|refactor|revert|perf|style|build|ci)\//

/**
 * M.22 — Regex matching the chanakya UUID auto-branch created by Sandbox.create().
 * Format: chanakya/<runId>/<taskId> (UUIDs are lowercase hex + hyphens).
 */
const CHANAKYA_UUID_BRANCH_RE = /^chanakya\/[0-9a-f-]+\/[0-9a-f-]+$/

/**
 * M.19 — Recover an existing PR URL from createPR-fail signals.
 *
 * When `gh pr create` errors with "a pull request for branch X already exists" the
 * existing PR URL is in stderr. The worker summary may also contain the URL when the
 * harness emitted implicit-complete earlier. Scope the regex to THIS repo so foreign
 * URLs in test fixtures or worker logs don't leak through.
 */
function extractRepoPrUrl(sandboxRoot: string, ...sources: Array<string | undefined | null>): string | undefined {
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

/**
 * M.13 — Detect the actual branch the worker is using in the sandbox worktree.
 * If the worker created a conventional feature branch, returns it.
 * Otherwise returns null (worker stayed on the chanakya UUID branch).
 */
function detectWorkerBranch(sandboxRoot: string): string | null {
  try {
    const branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: sandboxRoot,
      encoding: 'utf8',
    }).trim()
    return FEATURE_BRANCH_RE.test(branch) ? branch : null
  } catch {
    return null
  }
}

/** Load ~/.chanakya/config.json, silently returning {} on missing / malformed file. */
async function loadChanakyaConfig(): Promise<Record<string, unknown>> {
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
  // Coordination tools (optional)
  bus?: RunBus
  graph?: TaskGraph
  /** Adapter tier — when 'sdk', dispatch through src/agents/adapters/. Default 'cli' (legacy). */
  adapterTier?: 'cli' | 'sdk'
  /** Test-injection hooks. Production code leaves these undefined. */
  _harness?: { run: Harness['run'] }
  _sandboxFactory?: typeof Sandbox.create
  _selectAgent?: typeof selectAgent
  _sessionFactory?: (runId: string, taskId: string, bus?: RunBus) => Session
  /** Injection hook for adapter factory — allows tests to mock the adapter. */
  _adapterFactory?: (name: string, options: Record<string, unknown>) => AgentAdapter
  /** Injection hook for MCP server — allows tests to mock the server. */
  _mcpServerFactory?: (toolset: ReturnType<typeof ToolRegistry.assemble>, session: Session) => { start(): Promise<{ url: string }>; stop(): Promise<void> }
  /** M.11 — delay (ms) between push attempts; defaults to 1000. Tests pass 0 for speed. */
  _pushRetryDelayMs?: number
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
 * M.2 — Per-attempt wall-clock timeout in ms.
 * Defaults to 600_000 (10 min) but is overridable via CHANAKYA_AGENT_TIMEOUT_MS env var.
 */
function getAgentTimeoutMs(): number {
  const raw = process.env.CHANAKYA_AGENT_TIMEOUT_MS
  if (raw) {
    const parsed = parseInt(raw, 10)
    if (isFinite(parsed) && parsed > 0) return parsed
  }
  return 600_000
}

/**
 * M.2 — Per-attempt idle watchdog threshold in ms.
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

export async function dispatchOneTask(input: DispatchOneTaskInput): Promise<DispatchOneTaskResult> {
  const { runId, taskId, name, intent, agentType, baseBranch, model } = input
  const sandboxCreate = input._sandboxFactory ?? Sandbox.create
  const _selectAgentFn = input._selectAgent ?? selectAgent
  const harness = input._harness ?? new Harness()
  const sessionFactory = input._sessionFactory ?? ((r, t, b) => new Session(r, t, b))

  const decisionChain: Array<{ agent: string; model: string; reason: string }> = []
  const excludeAgents: string[] = []
  let lastFailureSummary = ''
  const createPr = shouldCreatePr(input.publishMode)

  // Load user config once; fall back to {} when the file is absent or malformed.
  const chanakyaConfig = await loadChanakyaConfig()

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // Create a fresh sandbox for each attempt. Include attempt number to avoid branch collisions
    // when the same (runId, taskId) pair is retried.
    const attemptTaskId = attempt === 1 ? taskId : `${taskId}-a${attempt}`
    let sandbox: Sandbox
    try {
      sandbox = await sandboxCreate(runId, attemptTaskId, baseBranch)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      lastFailureSummary = `Failed to create sandbox on attempt ${attempt}: ${msg}`
      break
    }

    const session = sessionFactory(runId, taskId, input.bus)
    const toolset = input.bus && input.graph
      ? ToolRegistry.assembleWithCoordination(sandbox, session, input.bus, input.graph, runId)
      : ToolRegistry.assemble(sandbox, session)

    // SDK-tier adapter dispatch does not require a CLI binary, so skip selectAgent's
    // `agent.available()` probe (which fails on CI/headless when the agent's CLI is absent).
    // The adapter is instantiated directly from agentType + model in the SDK branch below.
    let agent: Awaited<ReturnType<typeof selectAgent>> | null = null
    if (input.adapterTier !== 'sdk') {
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
      reason: input.adapterTier === 'sdk' ? `attempt ${attempt} (sdk)` : `attempt ${attempt}`,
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

    // SDK-tier adapter branch — bypasses CLI harness when adapterTier='sdk'.
    if (input.adapterTier === 'sdk') {
      const adapterFactory = input._adapterFactory ?? getAdapter
      const adapter = adapterFactory(agentType, {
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
        adapterTier: 'sdk',
        mcpUrl: url,
        ts: new Date().toISOString(),
      })

      try {
        const ac = new AbortController()
        const idleMs = getIdleTimeoutMs()
        let lastActivity = Date.now()
        const idleTimer = setInterval(() => {
          if (Date.now() - lastActivity > idleMs) {
            ac.abort()
            adapter.cancel().catch(() => {})
            clearInterval(idleTimer)
          }
        }, 100)

        let summary = ''
        let hasDone = false
        let failureMsg: string | undefined
        const usage = { input: 0, output: 0, cached: 0 }

        try {
          for await (const evt of adapter.start({
            intent,
            model: effectiveModel,
            sandboxRoot: sandbox.root,
            mcpServerUrl: mcpUrl,
            signal: ac.signal,
          })) {
            lastActivity = Date.now()
            if (evt.type === 'tool_call') session.append('tool_call', { name: evt.name, args: evt.args })
            if (evt.type === 'tool_result') session.append('tool_result', { callId: evt.callId, result: evt.result })
            if (evt.type === 'usage') {
              session.append('usage', { input: evt.inputTokens, output: evt.outputTokens, cached: evt.cachedTokens })
              usage.input += evt.inputTokens
              usage.output += evt.outputTokens
              usage.cached += evt.cachedTokens
            }
            if (evt.type === 'done') { summary = evt.summary; hasDone = true }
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
          clearInterval(idleTimer)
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

        if (hasDone) {
          if (!createPr) {
            if (!input.keepSandbox) await sandbox.remove().catch(() => {})
            return {
              taskId,
              status: 'success',
              diff,
              summary,
              artifacts: [],
              _sandbox: input.keepSandbox ? sandbox : undefined,
              decisionChain: [...decisionChain, { agent: agentType, model: model ?? '', reason: 'sdk-tier' }],
            }
          }
          // publish-mode=pr path: commit + push + createPR
          await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
          const diff2 = await sandbox.diffSinceBase().catch(() => '')
          let prUrl: string | undefined
          try {
            await sandbox.push()
            prUrl = await sandbox.createPR(
              `chanakya: ${name}`,
              `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${summary}`
            )
          } catch (e) {
            const stderr = (e as { stderr?: Buffer | string })?.stderr
            const stderrStr = typeof stderr === 'string' ? stderr : stderr?.toString('utf8')
            prUrl = extractRepoPrUrl(sandbox.root, stderrStr, summary)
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
            decisionChain: [...decisionChain, { agent: agentType, model: model ?? '', reason: 'sdk-tier' }],
          }
        }

        // Adapter failed — fall back to CLI for next attempt
        lastFailureSummary = failureMsg ?? 'adapter yielded no done event'
        decisionChain[decisionChain.length - 1].reason += ` (sdk-adapter failed: ${lastFailureSummary})`
        excludeAgents.push(agentType)
        await sandbox.remove().catch(() => {})
        continue
      } finally {
        await mcpServer.stop().catch(() => {})
      }
    }

    // SDK branch above already returned/continued; agent must be non-null on the CLI path.
    if (!agent) throw new Error('Internal: agent unset on CLI dispatch path')

    const agentTimeoutMs = getAgentTimeoutMs()
    const idleTimeoutMs = getIdleTimeoutMs()

    const output = await harness.run(agent, toolset, session, sandbox, {
      runGoal: intent,
      taskName: name,
      taskId,
      taskIntent: intent,
    }, agentTimeoutMs, idleTimeoutMs)

    const isSuccess = output.status === 'success' || (output.status === 'partial' && !!output.diff)

    // M.13 + M.14 — Discriminate implicit-complete by the canonical summary prefix.
    // _detectImplicitComplete always sets summary = '[implicit complete] PR: <url>'.
    // Using the summary prefix avoids disk I/O (session.events() reads JSONL from disk
    // and can be polluted across tests sharing the same runId).
    const isImplicit = isSuccess && output.summary.startsWith('[implicit complete]')

    if (isSuccess) {
      if (isImplicit) {
        const diff = await sandbox.diffSinceBase().catch(() => '')
        const implicitPrUrl = extractRepoPrUrl(sandbox.root, output.summary)

        if (!createPr) {
          if (!input.keepSandbox) {
            await sandbox.remove().catch(() => {})
          }
          return {
            taskId,
            status: 'success',
            prUrl: implicitPrUrl,
            diff,
            summary: output.summary,
            artifacts: output.artifacts ?? [],
            _sandbox: input.keepSandbox ? sandbox : undefined,
            decisionChain,
          }
        }

        // M.13 + M.14 — Implicit-complete path: do NOT commitAll.
        // Instead, detect worker's actual branch (M.13) and refuse to commit OOS files (M.14).
        //
        // The PR URL was already extracted by _detectImplicitComplete; the worker pushed
        // the branch themselves. We only need to detect the correct branch for createPR.
        //
        // commitAllowlisted with empty allowlist: if there are any uncommitted dirty files
        // in the worktree, this throws — caller catches and emits task_failed to prevent
        // the CLAUDE.md-destruction pattern. This is M.14's "simplest acceptable fix".
        try {
          sandbox.commitAllowlisted([], `chanakya: ${name} (${taskId.slice(0, 8)})`)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          const failSummary = `implicit-complete refused to commit: ${msg} — worker left OOS dirty files; task marked failed`
          console.error(`[M.14] ${failSummary}`)
          lastFailureSummary = failSummary
          await sandbox.remove().catch(() => {})
          // Don't retry — this is a correctness guard, not a transient failure.
          return {
            taskId,
            status: 'failure',
            diff: '',
            summary: failSummary,
            artifacts: [],
            error: failSummary,
            decisionChain,
          }
        }

        // M.13 — detect the worker's actual branch; fall back to sandbox.branch.
        const workerBranch = detectWorkerBranch(sandbox.root) ?? undefined

        let prUrl: string | undefined
        try {
          await sandbox.push()
          prUrl = await sandbox.createPR(
            `chanakya: ${name}`,
            `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${output.summary}`,
            workerBranch
          )
        } catch (e) {
          console.error(`Failed to create PR for task ${taskId} (implicit):`, e)
          // M.19 — gh "PR already exists" error includes the existing URL in stderr; worker
          // summary may also carry it from a prior implicit-complete. Scope-match this repo.
          const stderr = (e as { stderr?: Buffer | string })?.stderr
          const stderrStr = typeof stderr === 'string' ? stderr : stderr?.toString('utf8')
          prUrl = extractRepoPrUrl(sandbox.root, stderrStr, output.summary)
        }

        if (!input.keepSandbox) {
          await sandbox.remove().catch(() => {})
        }

        return {
          taskId,
          status: 'success',
          prUrl,
          diff,
          summary: output.summary,
          artifacts: output.artifacts ?? [],
          _sandbox: input.keepSandbox ? sandbox : undefined,
          decisionChain,
        }
      }

      if (!createPr) {
        const diff = await sandbox.diffSinceBase().catch(() => '')
        if (!input.keepSandbox) {
          await sandbox.remove().catch(() => {})
        }
        return {
          taskId,
          status: 'success',
          diff,
          summary: output.summary,
          artifacts: output.artifacts ?? [],
          _sandbox: input.keepSandbox ? sandbox : undefined,
          decisionChain,
        }
      }

      // Explicit success path: commit everything and open PR.
      await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
      const diff = await sandbox.diffSinceBase().catch(() => '')

      let prUrl: string | undefined
      try {
        await sandbox.push()
        prUrl = await sandbox.createPR(
          `chanakya: ${name}`,
          `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${output.summary}`
        )
      } catch (e) {
        console.error(`Failed to create PR for task ${taskId}:`, e)
        // M.19 — recover existing PR URL from gh stderr / worker summary on failure.
        const stderr = (e as { stderr?: Buffer | string })?.stderr
        const stderrStr = typeof stderr === 'string' ? stderr : stderr?.toString('utf8')
        prUrl = extractRepoPrUrl(sandbox.root, stderrStr, output.summary)
      }

      if (!input.keepSandbox) {
        await sandbox.remove().catch(() => {})
      }

      return {
        taskId,
        status: 'success',
        prUrl,
        diff,
        summary: output.summary,
        artifacts: output.artifacts ?? [],
        _sandbox: input.keepSandbox ? sandbox : undefined,
        decisionChain,
      }
    }

    // M.3 — Salvage cascade work before falling back to the next agent.
    // If the failed agent left commits or uncommitted changes, try to recover
    // rather than discarding the work and starting from scratch.
    if (!createPr) {
      session.append('salvage:skipped', { reason: 'publish-disabled', taskId })
    }
    const salvageResult = createPr
      ? await _trySalvage(sandbox, session, agent.name, taskId, name, intent, input.keepSandbox, input._pushRetryDelayMs)
      : null
    if (salvageResult) {
      decisionChain[decisionChain.length - 1].reason += ` (salvaged)`
      if (!input.keepSandbox) {
        await sandbox.remove().catch(() => {})
      }
      return {
        taskId,
        status: 'success',
        prUrl: salvageResult.prUrl,
        diff: salvageResult.diff,
        summary: salvageResult.summary,
        artifacts: [],
        _sandbox: input.keepSandbox ? sandbox : undefined,
        decisionChain,
      }
    }

    // Attempt failed — record, clean up, try next agent
    lastFailureSummary = output.summary
    decisionChain[decisionChain.length - 1].reason += ` (failed: ${output.summary})`
    excludeAgents.push(agent.name)
    await sandbox.remove().catch(() => {})
  }

  // All attempts exhausted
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

// ---------------------------------------------------------------------------
// M.3 — Salvage helper
// ---------------------------------------------------------------------------

interface SalvageResult {
  prUrl?: string
  diff: string
  summary: string
}

/**
 * M.11 — Safely recover the local commit SHA from the sandbox worktree.
 * Returns empty string if git rev-parse fails (e.g. temp dir without git init in tests).
 */
function _safeRevParseHead(worktreeRoot: string): string {
  try {
    const { execFileSync: _execFileSync } = require('node:child_process') as typeof import('node:child_process')
    return _execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeRoot,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  } catch {
    return ''
  }
}

/**
 * Attempt to salvage work from a failed agent's sandbox before falling back.
 * Returns a SalvageResult if the sandbox has recoverable work, or null if empty.
 *
 * M.22 guards:
 *  1. Refuse when worker is on the chanakya UUID auto-branch (^chanakya/<uuid>/<uuid>$).
 *  2. Refuse when worker is on a non-conventional branch (no feat|fix|chore|... prefix).
 *  3. Refuse (no-commits-and-no-allowlist) when worker has only uncommitted changes but no
 *     commits — we cannot safely scope what to include without an explicit allowlist.
 *  4. When commits exist (worker on conventional branch) → push + open PR. No commitAll.
 *
 * M.11: if push fails, retry exactly once after pushRetryDelayMs (default 1s).
 * On second failure, emit salvage:push_failed event with commitSha and return null.
 */
async function _trySalvage(
  sandbox: Sandbox,
  session: Session,
  agentName: string,
  taskId: string,
  taskName: string,
  intent: string,
  _keepSandbox?: boolean,
  pushRetryDelayMs = 1000
): Promise<SalvageResult | null> {
  const hasCommits = sandbox.hasCommitsBeyondBase?.() ?? false
  const hasChanges = sandbox.hasUncommittedChanges?.() ?? false

  if (!hasCommits && !hasChanges) return null

  // M.22 Guard 1 + 2: check the branch the worker is actually on.
  const branch = sandbox.currentBranch?.() ?? sandbox.branch
  if (CHANAKYA_UUID_BRANCH_RE.test(branch) || !SALVAGE_BRANCH_RE.test(branch)) {
    session.append('salvage:skipped', { reason: 'no-feature-branch', branch, taskId })
    return null
  }

  // M.22 Guard 3: uncommitted changes only, no commits → refuse (no safe allowlist).
  if (!hasCommits && hasChanges) {
    session.append('salvage:skipped', { reason: 'no-commits-and-no-allowlist', branch, taskId })
    return null
  }

  // Worker is on a conventional branch and has commits — safe to salvage.
  try {
    // Derive committed file list for telemetry (best-effort).
    let committedFiles: string[] = []
    try {
      const { execFileSync: _execFileSync } = await import('node:child_process')
      const raw = _execFileSync(
        'git', ['diff', '--name-only', `${(sandbox as any).baseBranch ?? 'main'}..HEAD`],
        { cwd: sandbox.root, encoding: 'utf8', stdio: 'pipe' }
      )
      committedFiles = raw.trim().split('\n').filter(Boolean)
    } catch {
      // Best-effort — ignore on failure.
    }

    const diff = await sandbox.diffSinceBase().catch(() => '')

    // Push the branch if not already pushed.
    // M.11: retry push exactly once after a short delay to self-heal transient network blips.
    const isAlreadyPushed = sandbox.remoteBranchUrl?.() !== null
    if (!isAlreadyPushed) {
      try {
        await sandbox.push()
      } catch (pushErr1) {
        await new Promise<void>(resolve => setTimeout(resolve, pushRetryDelayMs))
        try {
          await sandbox.push()
        } catch (pushErr2) {
          const commitSha = _safeRevParseHead(sandbox.root)
          const errMsg = pushErr2 instanceof Error ? pushErr2.message : String(pushErr2)
          session.append('salvage:push_failed', { taskId, branch, commitSha, error: errMsg })
          console.error(
            `Salvage push failed for task ${taskId} (commit ${commitSha || '(unknown)'}): ${errMsg}`
          )
          return null
        }
      }
    }

    // Open a PR.
    let prUrl: string | undefined
    try {
      prUrl = await sandbox.createPR(
        `chanakya: ${taskName} [salvaged]`,
        `Salvaged work from agent ${agentName} — agent failed to call task_complete but left commits.\n\n**Intent:** ${intent}`,
        branch
      )
    } catch (e) {
      console.error(`Failed to create salvage PR for task ${taskId}:`, e)
      // M.19 — recover existing PR URL from gh stderr on duplicate-PR error during salvage.
      const stderr = (e as { stderr?: Buffer | string })?.stderr
      const stderrStr = typeof stderr === 'string' ? stderr : stderr?.toString('utf8')
      prUrl = extractRepoPrUrl(sandbox.root, stderrStr)
    }

    const summary = `[salvaged from ${agentName}] ${prUrl ?? 'commits pushed but PR creation failed'}`

    // Emit task_complete:salvaged so postmortems can identify recovered runs.
    session.append('task_complete', {
      summary,
      source: 'salvaged',
      prUrl: prUrl ?? null,
      agent: agentName,
      branch,
      files: committedFiles,
    })

    // Emit salvage:committed telemetry event.
    session.append('salvage:committed', { branch, files: committedFiles, prUrl: prUrl ?? null })

    return { prUrl, diff, summary }
  } catch (err) {
    console.error(`Salvage attempt failed for task ${taskId}:`, err)
    return null
  }
}
