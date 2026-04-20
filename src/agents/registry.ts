import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { AGENT_CATALOG } from './catalog'
import type { AliasStrategy } from '../bench/resolve'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface RegistryModelEntry {
  id: string
  effort: Effort
  intents: string[]
  benchAlias?: string
}

export interface AgentConfig {
  name: string
  cli: string
  checkAvailable: string
  quotaCheckCmd: string | null
  quotaErrorPattern?: string
  quotaCheckTTLHours?: number
  aliasStrategy?: AliasStrategy
  authConfig?: {
    envVar: string
    envValue: string
  }
  models: RegistryModelEntry[]
}

export interface Registry {
  agents: AgentConfig[]
}

function chanakyaHome(): string {
  return process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
}

const MODELS_JSON_PATH = () => path.join(chanakyaHome(), 'models.json')
const AGENTS_D_PATH = () => path.join(chanakyaHome(), 'agents.d')

export const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

function buildDefaults(): Registry {
  const effortMap: Record<string, Effort> = {
    'gemini-3.1-flash-lite-preview': 'low',
    'gemini-3-flash-preview': 'medium',
    'gemini-3.1-pro-preview': 'high',
    'claude-haiku-4-5-20251001': 'low',
    'claude-sonnet-4-6': 'medium',
    'claude-opus-4-5': 'high',
    'claude-opus-4-6': 'xhigh',
    'claude-opus-4-7': 'max',
    'antigravity-claude-sonnet-4-6': 'medium',
    'antigravity-claude-opus-4-6-thinking': 'xhigh',
    'antigravity-gemini-3.1-pro-high': 'high',
    'antigravity-gemini-3.1-pro-low': 'medium',
    'antigravity-gemini-3-flash': 'medium',
    'antigravity-gpt-oss-120b': 'high',
    'anthropic/claude-sonnet-4-5': 'medium',
    'anthropic/claude-haiku-4-5': 'low',
    'anthropic/claude-opus-4-1': 'high',
    'openai/gpt-5': 'high',
    'google/gemini-3-pro': 'high',
  }
  const intentMap: Record<string, string[]> = {
    'gemini-3.1-flash-lite-preview': ['coding'],
    'gemini-3-flash-preview': ['coding', 'reviewing'],
    'gemini-3.1-pro-preview': ['coding', 'reasoning', 'reviewing'],
    'claude-haiku-4-5-20251001': ['coding', 'reviewing', 'text'],
    'claude-sonnet-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-7': ['coding', 'reviewing', 'reasoning', 'text'],
    'antigravity-claude-sonnet-4-6': ['coding', 'reviewing', 'text'],
    'antigravity-claude-opus-4-6-thinking': ['coding', 'reasoning'],
    'antigravity-gemini-3.1-pro-high': ['coding', 'reasoning'],
    'antigravity-gemini-3.1-pro-low': ['coding', 'reasoning'],
    'antigravity-gemini-3-flash': ['coding'],
    'antigravity-gpt-oss-120b': ['coding', 'text'],
    'anthropic/claude-sonnet-4-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'anthropic/claude-haiku-4-5': ['coding', 'reviewing', 'text'],
    'anthropic/claude-opus-4-1': ['coding', 'reviewing', 'reasoning', 'text'],
    'openai/gpt-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'google/gemini-3-pro': ['coding', 'reviewing', 'reasoning', 'text'],
  }

  return {
    agents: AGENT_CATALOG.map((entry) => ({
      name: entry.name,
      cli: entry.cli,
      checkAvailable: entry.name === 'antigravity' ? 'ag chat --help' : entry.checkAvailable,
      quotaCheckCmd: entry.checkQuota,
      quotaErrorPattern: entry.checkQuota ? 'quota|TerminalQuotaError|RESOURCE_EXHAUSTED' : undefined,
      quotaCheckTTLHours: entry.checkQuota ? 6 : undefined,
      models: entry.models.map((m) => ({
        id: m.id,
        effort: effortMap[m.id] ?? 'medium',
        intents: intentMap[m.id] ?? ['coding'],
      })),
    })),
  }
}

async function loadDropIns(): Promise<AgentConfig[]> {
  const dir = AGENTS_D_PATH()
  try {
    const names = await fs.readdir(dir)
    const out: AgentConfig[] = []
    for (const n of names.filter(n => n.endsWith('.json'))) {
      const raw = await fs.readFile(path.join(dir, n), 'utf-8')
      out.push(JSON.parse(raw) as AgentConfig)
    }
    return out
  } catch (err: any) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
}

export async function loadRegistry(): Promise<Registry> {
  const modelsPath = MODELS_JSON_PATH()
  let base: Registry
  try {
    const raw = await fs.readFile(modelsPath, 'utf-8')
    base = JSON.parse(raw) as Registry
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
    base = buildDefaults()
    await fs.mkdir(path.dirname(modelsPath), { recursive: true })
    await fs.writeFile(modelsPath, JSON.stringify(base, null, 2), 'utf-8')
  }

  const dropIns = await loadDropIns()
  const byName = new Map(base.agents.map(a => [a.name, a]))
  for (const d of dropIns) byName.set(d.name, d)  // drop-in wins
  return { agents: [...byName.values()] }
}
