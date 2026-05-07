/**
 * Compute cost telemetry from a cnk run subagent and the Claude session JSONL
 * it produced. Dedup by message.id, sum tokens, multiply by per-Mtok pricing.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

interface PricingRow {
  input: number
  output: number
  cacheCreate5m: number
  cacheCreate1h: number
  cacheRead: number
}

const PRICING: Record<string, PricingRow> = {
  'claude-sonnet-4-6': { input: 3, output: 15, cacheCreate5m: 3.75, cacheCreate1h: 6, cacheRead: 0.3 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheCreate5m: 1.25, cacheCreate1h: 2, cacheRead: 0.1 },
  'claude-opus-4-6': { input: 15, output: 75, cacheCreate5m: 18.75, cacheCreate1h: 30, cacheRead: 1.5 },
}

const DEFAULT_MODEL = 'claude-sonnet-4-6'

interface MessageUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
}

interface ClaudeSessionLine {
  type?: string
  message?: {
    id?: string
    model?: string
    usage?: MessageUsage
  }
}

interface CnkSubagentLine {
  event?: {
    type?: string
    cwd?: string
    agent?: string
    model?: string
  }
}

export interface UsageTokens {
  input: number
  output: number
  cacheCreate5m: number
  cacheCreate1h: number
  cacheRead: number
}

export interface UsageCost {
  input: number
  output: number
  cacheCreate5m: number
  cacheCreate1h: number
  cacheRead: number
  total: number
}

export interface UsageResult {
  runId: string
  cwd: string
  sessionId: string
  model: string
  turns: number
  tokens: UsageTokens
  cost: UsageCost
}

function cnkHome(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

function claudeProjectsBase(): string {
  return join(homedir(), '.claude', 'projects')
}

/**
 * Sanitize a directory path to a Claude projects subdir name. Claude Code
 * resolves symlinks before sanitizing (e.g. /tmp → /private/tmp on macOS),
 * then replaces every `/` with `-` (leading slash becomes leading `-`).
 */
function sanitizeCwdForProjectDir(cwd: string): string {
  const absolute = resolve(cwd)
  let real: string
  try {
    real = realpathSync(absolute)
  } catch {
    real = absolute
  }
  return real.replace(/\//g, '-')
}

function findLatestSessionJsonl(projectDir: string): string | null {
  if (!existsSync(projectDir)) return null
  const files = readdirSync(projectDir).filter(
    (f) => f.endsWith('.jsonl') && !f.startsWith('.'),
  )
  if (files.length === 0) return null
  const ranked = files
    .map((f) => {
      const path = join(projectDir, f)
      return { path, mtime: statSync(path).mtimeMs }
    })
    .sort((a, b) => b.mtime - a.mtime)
  return ranked[0]!.path
}

function readCnkSubagentCwd(subagentId: string): string {
  const path = join(cnkHome(), 'subagents', `${subagentId}.jsonl`)
  if (!existsSync(path)) {
    throw new Error(`subagent JSONL not found: ${path}`)
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as CnkSubagentLine
      if (parsed.event?.type === 'subagent_started' && parsed.event.cwd) {
        return parsed.event.cwd
      }
    } catch {
      // skip malformed lines
    }
  }
  throw new Error(`no subagent_started event with cwd in cnk JSONL for ${subagentId}`)
}

interface SessionAggregate {
  model: string
  tokens: UsageTokens
  turns: number
}

function readClaudeSession(sessionJsonlPath: string): SessionAggregate {
  if (!existsSync(sessionJsonlPath)) {
    throw new Error(`Claude session JSONL not found: ${sessionJsonlPath}`)
  }
  const tokens: UsageTokens = {
    input: 0,
    output: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cacheRead: 0,
  }
  const seen = new Set<string>()
  let model = DEFAULT_MODEL

  for (const line of readFileSync(sessionJsonlPath, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: ClaudeSessionLine
    try {
      parsed = JSON.parse(trimmed) as ClaudeSessionLine
    } catch {
      continue
    }
    if (parsed.type !== 'assistant') continue
    const message = parsed.message
    if (!message || !message.id || !message.usage) continue
    if (seen.has(message.id)) continue
    seen.add(message.id)

    if (message.model) model = message.model

    const u = message.usage
    tokens.input += u.input_tokens ?? 0
    tokens.output += u.output_tokens ?? 0
    tokens.cacheRead += u.cache_read_input_tokens ?? 0
    tokens.cacheCreate5m += u.cache_creation?.ephemeral_5m_input_tokens ?? 0
    tokens.cacheCreate1h += u.cache_creation?.ephemeral_1h_input_tokens ?? 0
  }

  return { model, tokens, turns: seen.size }
}

function pickPricing(model: string): { rates: PricingRow; matchedModel: string } {
  if (PRICING[model]) return { rates: PRICING[model]!, matchedModel: model }
  for (const key of Object.keys(PRICING)) {
    if (model.startsWith(key)) return { rates: PRICING[key]!, matchedModel: key }
  }
  process.stderr.write(`warn: unknown model "${model}", falling back to ${DEFAULT_MODEL} rates\n`)
  return { rates: PRICING[DEFAULT_MODEL]!, matchedModel: DEFAULT_MODEL }
}

export function computeCost(model: string, tokens: UsageTokens): UsageCost {
  const { rates } = pickPricing(model)
  const cost = {
    input: (tokens.input / 1_000_000) * rates.input,
    output: (tokens.output / 1_000_000) * rates.output,
    cacheCreate5m: (tokens.cacheCreate5m / 1_000_000) * rates.cacheCreate5m,
    cacheCreate1h: (tokens.cacheCreate1h / 1_000_000) * rates.cacheCreate1h,
    cacheRead: (tokens.cacheRead / 1_000_000) * rates.cacheRead,
    total: 0,
  }
  cost.total = cost.input + cost.output + cost.cacheCreate5m + cost.cacheCreate1h + cost.cacheRead
  return cost
}

export interface ComputeUsageOptions {
  /** Override the cnk subagent JSONL path (test seam). */
  subagentJsonlPath?: string
  /** Override the Claude session JSONL path (test seam). */
  sessionJsonlPath?: string
}

export function computeUsage(subagentId: string, opts: ComputeUsageOptions = {}): UsageResult {
  const cwd =
    opts.subagentJsonlPath !== undefined
      ? readCwdFromCnkJsonl(opts.subagentJsonlPath)
      : readCnkSubagentCwd(subagentId)

  let sessionPath: string
  if (opts.sessionJsonlPath !== undefined) {
    sessionPath = opts.sessionJsonlPath
  } else {
    const projectDir = join(claudeProjectsBase(), sanitizeCwdForProjectDir(cwd))
    const found = findLatestSessionJsonl(projectDir)
    if (!found) {
      throw new Error(`no Claude session JSONL found for cwd ${cwd} (project dir: ${projectDir})`)
    }
    sessionPath = found
  }

  const sessionId = sessionPath.split('/').pop()?.replace(/\.jsonl$/, '') ?? 'unknown'
  const { model, tokens, turns } = readClaudeSession(sessionPath)
  const cost = computeCost(model, tokens)

  return {
    runId: subagentId,
    cwd,
    sessionId,
    model,
    turns,
    tokens,
    cost,
  }
}

function readCwdFromCnkJsonl(path: string): string {
  if (!existsSync(path)) {
    throw new Error(`subagent JSONL not found: ${path}`)
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as CnkSubagentLine
      if (parsed.event?.type === 'subagent_started' && parsed.event.cwd) {
        return parsed.event.cwd
      }
    } catch {
      // skip
    }
  }
  throw new Error(`no subagent_started event with cwd in ${path}`)
}

export function formatHumanReadable(r: UsageResult): string {
  const fmt = (n: number) => n.toLocaleString('en-US')
  const dollar = (n: number) => `$${n.toFixed(4)}`
  return [
    `runId    : ${r.runId}`,
    `cwd      : ${r.cwd}`,
    `session  : ${r.sessionId}`,
    `model    : ${r.model}`,
    `turns    : ${r.turns} (dedupped)`,
    '',
    'tokens',
    `  input            : ${fmt(r.tokens.input)}`,
    `  output           : ${fmt(r.tokens.output)}`,
    `  cache_create_5m  : ${fmt(r.tokens.cacheCreate5m)}`,
    `  cache_create_1h  : ${fmt(r.tokens.cacheCreate1h)}`,
    `  cache_read       : ${fmt(r.tokens.cacheRead)}`,
    '',
    'cost (USD)',
    `  input            : ${dollar(r.cost.input)}`,
    `  output           : ${dollar(r.cost.output)}`,
    `  cache_create_5m  : ${dollar(r.cost.cacheCreate5m)}`,
    `  cache_create_1h  : ${dollar(r.cost.cacheCreate1h)}`,
    `  cache_read       : ${dollar(r.cost.cacheRead)}`,
    `  ${'-'.repeat(28)}`,
    `  TOTAL            : ${dollar(r.cost.total)}`,
  ].join('\n')
}

export function formatJson(r: UsageResult): string {
  return JSON.stringify(r, null, 2)
}
