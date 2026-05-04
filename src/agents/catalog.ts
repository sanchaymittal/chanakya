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
   * Statically known models for this agent. If omitted, the models are populated
   * dynamically via `listModels` CLI probe.
   */
  models?: ModelEntry[]
  checkAvailable: string
  checkQuota: string | null  // null = no quota concept (e.g. Claude Code)
  listModels: string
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
  },
]

export function getAgent(name: AgentName): AgentEntry | undefined {
  return AGENT_CATALOG.find((entry) => entry.name === name)
}

export function getDefaultModel(name: AgentName): string | undefined {
  return getAgent(name)?.defaultModel
}


export function listAgents(): AgentName[] {
  return AGENT_CATALOG.map((entry) => entry.name)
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
    isPinned?: boolean  // True when agentType is not 'auto' (user pinned a specific agent)
  },
): Promise<{ name: string; model: string }> {
  const excludeSet = new Set(ctx.excludeAgents ?? [])
  let agentName: string | undefined = agentFlag === 'auto' ? undefined : agentFlag
  let modelName: string | undefined = modelFlag

  // If the explicitly requested agent is excluded, clear it to force auto-selection
  // UNLESS the agent was pinned (agentFlag !== 'auto'), in which case pin overrides exclusion
  if (agentName && excludeSet.has(agentName) && agentFlag === 'auto') {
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
      { benchProvider: ctx.benchProvider, config: ctx.config, agents: filteredAgents, isPinned: ctx.isPinned },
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

  // When pinned, agentName MUST be resolved by this point
  if (ctx.isPinned && !agentName) {
    throw new Error(`Pinned agent "${agentFlag}" could not be resolved. Check agent catalog and exclusions.`)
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

  return { name: entry.name, model: modelName }
}
