import type { CodingAgent } from './index'
import { selectModel } from './select'
import type { BenchProvider } from '../bench/types'

export type AgentName = 'gemini' | 'claude-code' | 'antigravity' | 'opencode'

export interface ModelEntry {
  id: string
  description: string
}

export interface AgentEntry {
  name: AgentName
  cli: string
  defaultModel: string
  /**
   * Static model list for this agent. When undefined, the registry pulls the
   * list dynamically via `listModels` and caches the result under
   * `~/.chanakya/cache/<name>-models.json` (24h TTL, stale-on-failure).
   */
  models?: ModelEntry[]
  checkAvailable: string
  checkQuota: string | null  // null = no quota concept (e.g. Claude Code)
  listModels: string
  /**
   * Default adapter tier for this agent when `--adapter-tier` is not passed.
   * P41-r8 sunset Phase 2: agents whose SDK adapter is validated end-to-end
   * default to `'sdk'` (in-process); legacy CLI subprocess wrap available
   * via explicit `--adapter-tier=cli`. Agents without an SDK adapter must
   * stay on `'cli'`. When the field is absent the resolver falls back to
   * `'cli'` for safety.
   */
  defaultTier?: 'cli' | 'sdk'
}

export const AGENT_CATALOG: AgentEntry[] = [
  {
    name: 'gemini',
    cli: 'gemini',
    defaultModel: 'gemini-3.1-flash-lite-preview',
    models: [
      { id: 'gemini-3.1-flash-lite-preview', description: 'Fast, low cost — use for impl' },
      { id: 'gemini-3-flash-preview',        description: 'Balanced — use for review' },
      { id: 'gemini-3.1-pro-preview',        description: 'Most capable — use for planning/reasoning' },
    ],
    checkAvailable: 'which gemini',
    checkQuota:     'gemini -p "hi" 2>&1 | grep -i quota',
    listModels:     'gemini models list',
    defaultTier:    'sdk', // PR #324 validated end-to-end (runId ec585fdf-…)
  },
  {
    name: 'claude-code',
    cli: 'claude',
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { id: 'claude-haiku-4-5-20251001', description: 'Fastest, cheapest' },
      { id: 'claude-sonnet-4-6',         description: 'Balanced, default' },
      { id: 'claude-opus-4-6',           description: 'Most capable, highest cost' },
    ],
    checkAvailable: 'which claude',
    checkQuota:     null,
    listModels:     'claude models',
    defaultTier:    'sdk', // PR #326 validated end-to-end (runId 501c627f-…)
  },
  {
    name: 'antigravity',
    cli: 'ag',
    defaultModel: 'antigravity-claude-sonnet-4-6',
    models: [
      { id: 'antigravity-claude-sonnet-4-6',          description: 'Claude Sonnet via Antigravity, default' },
      { id: 'antigravity-claude-opus-4-6-thinking',   description: 'Claude Opus with extended thinking via Antigravity' },
      { id: 'antigravity-gemini-3.1-pro-high',        description: 'Gemini Pro high-compute via Antigravity' },
      { id: 'antigravity-gemini-3.1-pro-low',         description: 'Gemini Pro low-compute via Antigravity' },
      { id: 'antigravity-gemini-3-flash',             description: 'Gemini Flash via Antigravity' },
      { id: 'antigravity-gpt-oss-120b',               description: 'GPT OSS 120B via Antigravity' },
    ],
    checkAvailable: 'ag chat --help',
    checkQuota:     null,
    listModels:     'ag models',
    defaultTier:    'sdk', // PR #324 validated end-to-end
  },
  {
    name: 'opencode',
    cli: 'opencode',
    defaultModel: 'opencode/claude-sonnet-4-6',
    // models pulled dynamically via `opencode models` and cached 24h.
    // See src/agents/models-cache.ts.
    checkAvailable: 'which opencode',
    checkQuota:     null,
    listModels:     'opencode models',
    defaultTier:    'sdk', // PR #324 validated wiring (runId b81579f0-…)
  },
]

export function getAgent(name: AgentName): AgentEntry | undefined {
  return AGENT_CATALOG.find((entry) => entry.name === name)
}

export function getDefaultModel(name: AgentName): string | undefined {
  return getAgent(name)?.defaultModel
}

/**
 * Resolve the default adapter tier for an agent. Falls back to `'cli'` when
 * the agent isn't in the catalog or has no `defaultTier` field set — that
 * preserves the pre-P41-r8 default. Drop-in agents registered via
 * `~/.chanakya/agents.d/` therefore stay on the CLI subprocess wrap unless
 * they explicitly opt in via the JSON.
 */
export function getDefaultTier(name: string | undefined): 'cli' | 'sdk' {
  if (!name || name === 'auto') return 'cli'
  return AGENT_CATALOG.find((entry) => entry.name === name)?.defaultTier ?? 'cli'
}

export function listAgents(): AgentName[] {
  return AGENT_CATALOG.map((entry) => entry.name)
}

function _makeAgent(_name: AgentName, _model?: string): CodingAgent {
  // P41-r10 sunset Phase 4: CLI subprocess wrap removed for ALL agents — every
  // catalog entry now has an SDK adapter and `defaultTier:'sdk'`. The selectAgent
  // → _makeAgent path remains in the source for backward-compatibility test
  // hooks, but reaching it at runtime is a programming error: callers must
  // route through the SDK branch in `src/core/dispatch-one-task.ts`. Operators
  // who need the legacy CLI subprocess wrap should pin chanakya@<P41-r10.
  throw new Error(
    `CLI tier fully removed in P41-r10 (Phase 4 sunset). All agents now use the ` +
    `SDK adapter exclusively. Pin chanakya@<P41-r10 for the legacy CLI subprocess wrap.`
  )
}

export async function selectAgent(
  agentFlag: string | undefined,
  modelFlag: string | undefined,
  ctx: {
    intent: string
    effort: string
    constraints?: Record<string, unknown> | {
      maxInputPricePerM?: number
      maxOutputPricePerM?: number
      minContextWindow?: number
    }
    config: any
    benchProvider: BenchProvider
    excludeAgents?: string[]
  },
): Promise<CodingAgent> {
  const excludeSet = new Set(ctx.excludeAgents ?? [])
  let agentName: string | undefined = agentFlag === 'auto' ? undefined : agentFlag
  let modelName: string | undefined = modelFlag

  // If the explicitly requested agent is excluded, clear it to force auto-selection
  if (agentName && excludeSet.has(agentName)) {
    agentName = undefined
    modelName = undefined
  }

  // If both flags are missing (or cleared due to exclusion), use autonomous selection
  if (!agentName && !modelName) {
    // Build a filtered agent list excluding already-failed agents
    const { agents: registryAgents } = await (await import('./registry')).loadRegistry()
    const filteredAgents = registryAgents.filter(a => !excludeSet.has(a.name))
    if (filteredAgents.length === 0) {
      throw new Error(
        `No agents available after excluding: ${[...excludeSet].join(', ')}`,
      )
    }
    const decision = await selectModel(
      { intent: ctx.intent, effort: ctx.effort, constraints: ctx.constraints as Record<string, unknown> | undefined },
      { benchProvider: ctx.benchProvider, config: ctx.config, agents: filteredAgents },
    )
    agentName = decision.agent
    modelName = decision.model
  }

  // Handle explicit agent/model selection or the result of autonomous selection
  if (agentName && !modelName) {
    // If only agent is specified, use its default model
    const entry = AGENT_CATALOG.find(e => e.name === agentName)
    if (!entry) {
      throw new Error(
        `Unknown agent type "${agentName}". Available: ${AGENT_CATALOG.map(e => e.name).join(', ')}`,
      )
    }
    modelName = entry.defaultModel
  }

  if (!agentName || !modelName) {
    throw new Error('Could not determine agent and model for selection.')
  }

  const entry = AGENT_CATALOG.find(e => e.name === agentName)
  if (!entry) {
    throw new Error(
      `Unknown agent type "${agentName}". Available: ${AGENT_CATALOG.map(e => e.name).join(', ')}`,
    )
  }

  const agent = _makeAgent(entry.name, modelName)
  if (await agent.available()) return agent
  throw new Error(
    `Agent "${agentName}" with model "${modelName}" not available. Check: ${entry.checkAvailable}`,
  )
}
