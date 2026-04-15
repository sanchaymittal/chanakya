import type { CodingAgent } from './index'
import { GeminiAgent } from './gemini-agent'
import { ClaudeAgent } from './claude-agent'

export type AgentName = 'gemini' | 'claude-code'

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
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', description: 'Fast, low cost, general purpose' },
      { id: 'gemini-2.5-pro',   description: 'More capable, higher cost' },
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

export async function selectAgent(type: string, model?: string): Promise<CodingAgent> {
  if (type === 'gemini') {
    const agent = new GeminiAgent(model)
    if (await agent.available()) return agent
    throw new Error(
      `No coding agent available for type "${type}". Install the required CLI and verify with: which gemini / which claude`
    )
  }

  if (type === 'claude-code') {
    const agent = new ClaudeAgent(model)
    if (await agent.available()) return agent
    throw new Error(
      `No coding agent available for type "${type}". Install the required CLI and verify with: which gemini / which claude`
    )
  }

  // auto: try gemini first, then claude-code
  const gemini = new GeminiAgent(model)
  if (await gemini.available()) return gemini

  const claude = new ClaudeAgent(model)
  if (await claude.available()) return claude

  throw new Error(
    `No coding agent available for type "${type}". Install the required CLI and verify with: which gemini / which claude`
  )
}
