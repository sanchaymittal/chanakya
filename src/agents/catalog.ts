import type { CodingAgent } from './index'
import { GeminiAgent } from './gemini-agent'
import { ClaudeAgent } from './claude-agent'
import { AntigravityCliAgent } from './antigravity-cli-agent'
import { OpencodeAgent } from './opencode-agent'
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
  models: ModelEntry[]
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
    checkAvailable: 'ag --version',
    checkQuota:     null,
    listModels:     'ag models',
  },
  {
    name: 'opencode',
    cli: 'opencode',
    defaultModel: 'opencode/claude-sonnet-4-6',
    models: [
      { id: 'opencode/claude-3-5-haiku', description: 'Anthropic Claude: Fast, low cost (Haiku).' },
      { id: 'opencode/claude-haiku-4-5', description: 'Anthropic Claude: Fast, low cost (Haiku 4-5).' },
      { id: 'opencode/claude-opus-4-1', description: 'Anthropic Claude: Most capable (Opus 4-1).' },
      { id: 'opencode/claude-opus-4-5', description: 'Anthropic Claude: Most capable (Opus 4-5).' },
      { id: 'opencode/claude-opus-4-6', description: 'Anthropic Claude: Most capable (Opus 4-6).' },
      { id: 'opencode/claude-opus-4-7', description: 'Anthropic Claude: Most capable (Opus 4-7).' },
      { id: 'opencode/claude-sonnet-4', description: 'Anthropic Claude: Balanced (Sonnet 4).' },
      { id: 'opencode/claude-sonnet-4-5', description: 'Anthropic Claude: Balanced (Sonnet 4-5).' },
      { id: 'opencode/claude-sonnet-4-6', description: 'Anthropic Claude: Balanced, default (Sonnet 4-6).' },
      { id: 'opencode/gpt-5', description: 'OpenAI GPT: GPT-5.' },
      { id: 'opencode/gpt-5-codex', description: 'OpenAI GPT: GPT-5 Codex.' },
      { id: 'opencode/gpt-5-nano', description: 'OpenAI GPT: GPT-5 Nano.' },
      { id: 'opencode/gpt-5.1', description: 'OpenAI GPT: GPT-5.1.' },
      { id: 'opencode/gpt-5.1-codex', description: 'OpenAI GPT: GPT-5.1 Codex.' },
      { id: 'opencode/gpt-5.1-codex-max', description: 'OpenAI GPT: GPT-5.1 Codex Max.' },
      { id: 'opencode/gpt-5.1-codex-mini', description: 'OpenAI GPT: GPT-5.1 Codex Mini.' },
      { id: 'opencode/gpt-5.2', description: 'OpenAI GPT: GPT-5.2.' },
      { id: 'opencode/gpt-5.2-codex', description: 'OpenAI GPT: GPT-5.2 Codex.' },
      { id: 'opencode/gpt-5.3-codex', description: 'OpenAI GPT: GPT-5.3 Codex.' },
      { id: 'opencode/gpt-5.3-codex-spark', description: 'OpenAI GPT: GPT-5.3 Codex Spark.' },
      { id: 'opencode/gpt-5.4', description: 'OpenAI GPT: GPT-5.4.' },
      { id: 'opencode/gpt-5.4-mini', description: 'OpenAI GPT: GPT-5.4 Mini.' },
      { id: 'opencode/gpt-5.4-nano', description: 'OpenAI GPT: GPT-5.4 Nano.' },
      { id: 'opencode/gpt-5.4-pro', description: 'OpenAI GPT: GPT-5.4 Pro.' },
      { id: 'opencode/gemini-3-flash', description: 'Google Gemini: Gemini 3 Flash.' },
      { id: 'opencode/gemini-3.1-pro', description: 'Google Gemini: Gemini 3.1 Pro.' },
      { id: 'opencode/glm-5', description: 'Zhipu GLM: GLM-5.' },
      { id: 'opencode/glm-5.1', description: 'Zhipu GLM: GLM-5.1.' },
      { id: 'opencode/kimi-k2.5', description: 'Kimi: Kimi K2.5.' },
      { id: 'opencode/minimax-m2.5', description: 'Minimax: Minimax M2.5.' },
      { id: 'opencode/minimax-m2.5-free', description: 'Minimax: Minimax M2.5 (free).' },
      { id: 'opencode/nemotron-3-super-free', description: 'Nvidia Nemotron: Nemotron 3 (super free).' },
      { id: 'opencode/qwen3.5-plus', description: 'Qwen: Qwen 3.5 Plus.' },
      { id: 'opencode/qwen3.6-plus', description: 'Qwen: Qwen 3.6 Plus.' },
      { id: 'opencode/big-pickle', description: 'Opencode: Big Pickle model.' },
    ],
    checkAvailable: 'which opencode',
    checkQuota:     null, // Assuming no quota concept for opencode initially
    listModels:     'opencode models', // Assuming a similar command for opencode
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

function _makeAgent(name: AgentName, model?: string): CodingAgent {
  switch (name) {
    case 'gemini': return new GeminiAgent(model)
    case 'claude-code': return new ClaudeAgent(model)
    case 'antigravity': return new AntigravityCliAgent(model)
    case 'opencode': return new OpencodeAgent(model)
  }
}

export async function selectAgent(
  agentFlag: string | undefined,
  modelFlag: string | undefined,
  ctx: { intent: string; effort: string; config: any; benchProvider: BenchProvider },
): Promise<CodingAgent> {
  let agentName: string | undefined = agentFlag
  let modelName: string | undefined = modelFlag

  // If both flags are missing, use autonomous selection
  if (!agentName && !modelName) {
    const decision = await selectModel(
      { intent: ctx.intent, effort: ctx.effort },
      { benchProvider: ctx.benchProvider, config: ctx.config },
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
