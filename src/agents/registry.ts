import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { AGENT_CATALOG } from './catalog'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type Intent = 'coding' | 'reasoning' | 'reviewing' | 'text' | 'image'

export interface RegistryModelEntry {
  id: string
  effort: Effort
  intents: Intent[]
}

export interface AgentConfig {
  name: string
  cli: string
  checkAvailable: string
  quotaCheckCmd: string | null
  quotaErrorPattern?: string
  quotaCheckTTLHours?: number
  authConfig?: {
    envVar: string
    envValue: string
  }
  models: RegistryModelEntry[]
}

export interface Registry {
  agents: AgentConfig[]
}

const MODELS_JSON_PATH = path.join(os.homedir(), '.chanakya', 'models.json')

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
  const intentMap: Record<string, Intent[]> = {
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

export async function loadRegistry(): Promise<Registry> {
  try {
    const raw = await fs.readFile(MODELS_JSON_PATH, 'utf-8')
    return JSON.parse(raw) as Registry
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
    const defaults = buildDefaults()
    await fs.mkdir(path.dirname(MODELS_JSON_PATH), { recursive: true })
    await fs.writeFile(MODELS_JSON_PATH, JSON.stringify(defaults, null, 2), 'utf-8')
    return defaults
  }
}
