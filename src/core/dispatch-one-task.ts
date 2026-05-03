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

