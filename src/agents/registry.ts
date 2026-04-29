import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { z } from 'zod'
import { AGENT_CATALOG } from './catalog'
import { getModelsForAgent } from './models-cache'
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

// ---------------------------------------------------------------------------
// Drop-in agent schema (zod)
// ---------------------------------------------------------------------------

// Conservative allowlist for command strings executed via exec() shell mode.
// Semicolons, &&, ||, backticks, $(), newlines, and other shell metacharacters
// are intentionally excluded to prevent shell injection from user-controlled
// drop-in JSON files.  If a probe command needs piping (e.g. `cmd | grep x`),
// wrap it in a dedicated shell script and reference that script here.
const SAFE_CMD_RE = /^[\w][\w\s\-/."'|@:]*$/

const safeCmdString = z.string().regex(SAFE_CMD_RE, {
  message: 'command contains disallowed shell metacharacters (;, &&, ||, $, `, newlines, etc.)',
})

const DropInModelEntrySchema = z.object({
  id: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
  intents: z.array(z.string()).min(1),
  benchAlias: z.string().optional(),
}).strict()

/** Zod schema for ~/.chanakya/agents.d/*.json drop-in agent entries.
 *  Unknown fields are rejected (strict mode) so typos surface immediately.
 *  checkAvailable / quotaCheckCmd must match a safe-command allowlist to
 *  prevent shell injection from user-controlled JSON files.
 */
export const DropInAgentSchema = z.object({
  name: z.string().min(1),
  cli: z.string().min(1),
  checkAvailable: safeCmdString,
  quotaCheckCmd: safeCmdString.nullable(),
  quotaErrorPattern: z.string().optional(),
  quotaCheckTTLHours: z.number().optional(),
  aliasStrategy: z.string().optional(),
  authConfig: z.object({
    envVar: z.string(),
    envValue: z.string(),
  }).optional(),
  models: z.array(DropInModelEntrySchema).min(1),
}).strict()

// ---------------------------------------------------------------------------

function chanakyaHome(): string {
  return process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
}

const MODELS_JSON_PATH = () => path.join(chanakyaHome(), 'models.json')
const AGENTS_D_PATH = () => path.join(chanakyaHome(), 'agents.d')

export const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

async function buildDefaults(): Promise<Registry> {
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
    'opencode/big-pickle': 'medium',
    'opencode/claude-3-5-haiku': 'low',
    'opencode/claude-haiku-4-5': 'low',
    'opencode/claude-opus-4-1': 'high',
    'opencode/claude-opus-4-5': 'xhigh',
    'opencode/claude-opus-4-6': 'xhigh',
    'opencode/claude-opus-4-7': 'max',
    'opencode/claude-sonnet-4': 'medium',
    'opencode/claude-sonnet-4-5': 'medium',
    'opencode/claude-sonnet-4-6': 'medium',
    'opencode/gemini-3-flash': 'low',
    'opencode/gemini-3.1-pro': 'high',
    'opencode/glm-5': 'medium',
    'opencode/glm-5.1': 'medium',
    'opencode/gpt-5': 'high',
    'opencode/gpt-5-codex': 'high',
    'opencode/gpt-5-nano': 'low',
    'opencode/gpt-5.1': 'high',
    'opencode/gpt-5.1-codex': 'high',
    'opencode/gpt-5.1-codex-max': 'max',
    'opencode/gpt-5.1-codex-mini': 'medium',
    'opencode/gpt-5.2': 'xhigh',
    'opencode/gpt-5.2-codex': 'xhigh',
    'opencode/gpt-5.3-codex': 'max',
    'opencode/gpt-5.3-codex-spark': 'max',
    'opencode/gpt-5.4': 'max',
    'opencode/gpt-5.4-mini': 'medium',
    'opencode/gpt-5.4-nano': 'low',
    'opencode/gpt-5.4-pro': 'max',
    'opencode/kimi-k2.5': 'medium',
    'opencode/minimax-m2.5': 'medium',
    'opencode/minimax-m2.5-free': 'low',
    'opencode/nemotron-3-super-free': 'low',
    'opencode/qwen3.5-plus': 'medium',
    'opencode/qwen3.6-plus': 'medium',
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
    'opencode/big-pickle': ['coding'],
    'opencode/claude-3-5-haiku': ['coding', 'reviewing', 'text'],
    'opencode/claude-haiku-4-5': ['coding', 'reviewing', 'text'],
    'opencode/claude-opus-4-1': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-opus-4-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-opus-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-opus-4-7': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-sonnet-4': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-sonnet-4-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/claude-sonnet-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gemini-3-flash': ['coding'],
    'opencode/gemini-3.1-pro': ['coding', 'reviewing', 'reasoning'],
    'opencode/glm-5': ['coding', 'text'],
    'opencode/glm-5.1': ['coding', 'text'],
    'opencode/gpt-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5-codex': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5-nano': ['coding', 'text'],
    'opencode/gpt-5.1': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.1-codex': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.1-codex-max': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.1-codex-mini': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.2': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.2-codex': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.3-codex': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.3-codex-spark': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.4': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.4-mini': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.4-nano': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/gpt-5.4-pro': ['coding', 'reviewing', 'reasoning', 'text'],
    'opencode/kimi-k2.5': ['coding', 'text'],
    'opencode/minimax-m2.5': ['coding', 'text'],
    'opencode/minimax-m2.5-free': ['coding', 'text'],
    'opencode/nemotron-3-super-free': ['coding', 'text'],
    'opencode/qwen3.5-plus': ['coding', 'text'],
    'opencode/qwen3.6-plus': ['coding', 'text'],
  }

  const agents: AgentConfig[] = []
  for (const entry of AGENT_CATALOG) {
    // Static list when provided; dynamic cached fetch when entry.models is undefined.
    const sourceModels = entry.models ?? (await getModelsForAgent(entry.name))
    agents.push({
      name: entry.name,
      cli: entry.cli,
      checkAvailable: entry.name === 'antigravity' ? 'ag chat --help' : entry.checkAvailable,
      quotaCheckCmd: entry.checkQuota,
      quotaErrorPattern: entry.checkQuota ? 'quota|TerminalQuotaError|RESOURCE_EXHAUSTED' : undefined,
      quotaCheckTTLHours: entry.checkQuota ? 6 : undefined,
      models: sourceModels.map((m) => ({
        id: m.id,
        effort: effortMap[m.id] ?? 'medium',
        intents: intentMap[m.id] ?? ['coding'],
      })),
    })
  }
  return { agents }
}

async function loadDropIns(): Promise<AgentConfig[]> {
  const dir = AGENTS_D_PATH()
  try {
    const names = await fs.readdir(dir)
    const out: AgentConfig[] = []
    for (const n of names.filter(n => n.endsWith('.json'))) {
      const filePath = path.join(dir, n)
      let parsed: unknown
      try {
        parsed = JSON.parse(await fs.readFile(filePath, 'utf-8'))
      } catch {
        console.warn(`[chanakya] drop-in agent ignored (JSON parse error): ${filePath}`)
        continue
      }
      const result = DropInAgentSchema.safeParse(parsed)
      if (!result.success) {
        const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')
        console.warn(`[chanakya] drop-in agent ignored (schema validation failed): ${filePath} — ${issues}`)
        continue
      }
      out.push(result.data as AgentConfig)
    }
    return out
  } catch (err: any) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
}

export async function loadRegistry(): Promise<Registry> {
  const seedPath = path.join(process.cwd(), 'config/default-registry.json')
  let base: Registry
  try {
    const raw = await fs.readFile(seedPath, 'utf-8')
    base = JSON.parse(raw) as Registry
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
    base = await buildDefaults()
  }
  if (!base.agents.length) base = await buildDefaults()

  const dropIns = await loadDropIns()
  const byName = new Map(base.agents.map(a => [a.name, a]))
  for (const d of dropIns) byName.set(d.name, d)  // drop-in wins
  return { agents: [...byName.values()] }
}
