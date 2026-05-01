import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { Harness } from '../runtime/harness'
import { ToolRegistry } from '../runtime/tool-registry'
import { selectAgent } from '../agents/catalog'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { Effort, IntentCategory, SelectionConstraints } from '../types/task'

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
  keepSandbox?: boolean
  // Coordination tools (optional)
  bus?: RunBus
  graph?: TaskGraph
  /** Test-injection hooks. Production code leaves these undefined. */
  _harness?: { run: Harness['run'] }
  _sandboxFactory?: typeof Sandbox.create
  _selectAgent?: typeof selectAgent
  _sessionFactory?: (runId: string, taskId: string, bus?: RunBus) => Session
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

    // Select agent, respecting excluded agents from prior failed attempts.
    let agent: Awaited<ReturnType<typeof selectAgent>>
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

    const decision = {
      agent: agent.name,
      model: agent.model,
      reason: `attempt ${attempt}`,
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
      })
    }

    const agentTimeoutMs = getAgentTimeoutMs()
    const idleTimeoutMs = getIdleTimeoutMs()

    const output = await harness.run(agent, toolset, session, sandbox, {
      runGoal: intent,
      taskName: name,
      taskId,
      taskIntent: intent,
    }, agentTimeoutMs, idleTimeoutMs)

    const isSuccess = output.status === 'success' || (output.status === 'partial' && !!output.diff)

    if (isSuccess) {
      // Commit + push + PR on the successful sandbox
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
    const salvageResult = await _trySalvage(sandbox, session, agent.name, taskId, name, intent, input.keepSandbox)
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
 * Attempt to salvage work from a failed agent's sandbox before falling back.
 * Returns a SalvageResult if the sandbox has recoverable work, or null if empty.
 *
 * Priority order:
 *  1. Branch already pushed with commits → open PR if missing, emit task_complete:salvaged.
 *  2. Branch has commits but not pushed → push + open PR, emit task_complete:salvaged.
 *  3. Only uncommitted changes → commit as "[salvaged from agent X]" + push + open PR.
 *  4. Nothing → return null (fallback to next agent).
 */
async function _trySalvage(
  sandbox: Sandbox,
  session: Session,
  agentName: string,
  taskId: string,
  taskName: string,
  intent: string,
  _keepSandbox?: boolean
): Promise<SalvageResult | null> {
  const hasCommits = sandbox.hasCommitsBeyondBase?.() ?? false
  const hasChanges = sandbox.hasUncommittedChanges?.() ?? false

  if (!hasCommits && !hasChanges) return null

  try {
    // Commit uncommitted changes if any.
    if (hasChanges) {
      await sandbox.commitAll(`[salvaged from agent ${agentName}] chanakya: ${taskName} (${taskId.slice(0, 8)})`)
    }

    const diff = await sandbox.diffSinceBase().catch(() => '')

    // Push the branch if not already pushed.
    const isAlreadyPushed = sandbox.remoteBranchUrl?.() !== null
    if (!isAlreadyPushed) {
      await sandbox.push()
    }

    // Open a PR.
    let prUrl: string | undefined
    try {
      prUrl = await sandbox.createPR(
        `chanakya: ${taskName} [salvaged]`,
        `Salvaged work from agent ${agentName} — agent failed to call task_complete but left commits.\n\n**Intent:** ${intent}`
      )
    } catch (e) {
      console.error(`Failed to create salvage PR for task ${taskId}:`, e)
    }

    const summary = `[salvaged from ${agentName}] ${prUrl ?? 'commits pushed but PR creation failed'}`

    // Emit task_complete:salvaged so postmortems can identify recovered runs.
    session.append('task_complete', { summary, source: 'salvaged', prUrl: prUrl ?? null, agent: agentName })

    return { prUrl, diff, summary }
  } catch (err) {
    console.error(`Salvage attempt failed for task ${taskId}:`, err)
    return null
  }
}
