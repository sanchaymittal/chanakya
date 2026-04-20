import type { CodingAgent } from './index'
import { GeminiAgent } from './gemini-agent'
import { ClaudeAgent } from './claude-agent'
import { AntigravityCliAgent } from './antigravity-cli-agent'
import { OpencodeAgent } from './opencode-agent'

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
    defaultModel: 'anthropic/claude-sonnet-4-5',
    models: [
      { id: 'anthropic/claude-sonnet-4-5', description: 'Balanced default' },
      { id: 'anthropic/claude-haiku-4-5',  description: 'Fast, cheap — use for review' },
      { id: 'anthropic/claude-opus-4-1',   description: 'Most capable — planning/reasoning' },
      { id: 'openai/gpt-5',                description: 'OpenAI alt provider' },
      { id: 'google/gemini-3-pro',         description: 'Google alt provider' },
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

export async function selectAgent(type: string, model?: string): Promise<CodingAgent> {
  if (type === 'auto') {
    for (const entry of AGENT_CATALOG) {
      const agent = _makeAgent(entry.name, model)
      if (await agent.available()) return agent
    }
    throw new Error(
      `No coding agent available. Install: ${AGENT_CATALOG.map(e => e.checkAvailable).join(' / ')}`
    )
  }

  const entry = AGENT_CATALOG.find(e => e.name === type)
  if (!entry) {
    throw new Error(
      `Unknown agent type "${type}". Available: ${AGENT_CATALOG.map(e => e.name).join(', ')}`
    )
  }

  const agent = _makeAgent(entry.name, model)
  if (await agent.available()) return agent
  throw new Error(
    `Agent "${type}" not available. Check: ${entry.checkAvailable}`
  )
}
