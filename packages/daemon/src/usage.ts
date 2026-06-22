/**
 * Compute cost telemetry from a cnk run subagent and the Claude session JSONL
 * it produced. Dedup by message.id, sum tokens, multiply by per-Mtok pricing.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, parse as parsePath, resolve } from 'node:path'
import { buildBurnSummary, estimateBurnCost, FREE_TIER_SERVICE_TIERS, type BurnSummary } from '@sanchaymittal/cnk-event'
import { TERMINAL_TYPES } from '@sanchaymittal/cnk-adapters'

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
  ts?: string
  event?: {
    type?: string
    cwd?: string
    agent?: string
    model?: string
    summary?: string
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
  burn: BurnSummary
}

interface CnkRunMetadata {
  agent: string | null
  model: string | null
  wallMs: number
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

/**
 * Find the Claude session JSONL by sessionId — looks for `<sessionId>.jsonl`
 * directly in the project dir. Eliminates the mtime-race attribution bug
 * (fix-list usage.ts:113/117/105) by correlating the cnk run to its specific
 * session via the sessionId recorded in cnk's `usage` event.
 */
function findSessionJsonlBySessionId(
  projectDir: string,
  sessionId: string,
): string | null {
  if (!existsSync(projectDir) || !sessionId) return null
  const candidate = join(projectDir, `${sessionId}.jsonl`)
  return existsSync(candidate) ? candidate : null
}

function readRunMetadataFromCnkJsonl(path: string): CnkRunMetadata {
  if (!existsSync(path)) return { agent: null, model: null, wallMs: 0 }
  let agent: string | null = null
  let model: string | null = null
  let startedAt = 0
  let terminalAt = 0
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as CnkSubagentLine
      if (parsed.event?.type === 'subagent_started') {
        if (agent === null && typeof parsed.event.agent === 'string') {
          agent = parsed.event.agent
        }
        if (model === null && typeof parsed.event.model === 'string') {
          model = parsed.event.model
        }
        if (startedAt === 0 && typeof parsed.ts === 'string') {
          startedAt = Date.parse(parsed.ts)
        }
      } else if (
        typeof parsed.event?.type === 'string' &&
        TERMINAL_TYPES.has(parsed.event.type as 'done' | 'error' | 'agent_init_failed')
      ) {
        if (typeof parsed.ts === 'string') {
          terminalAt = Date.parse(parsed.ts)
        }
      }
    } catch {
      // skip malformed lines
    }
  }
  const wallMs = startedAt > 0 && terminalAt >= startedAt ? terminalAt - startedAt : 0
  return { agent, model, wallMs }
}

interface CnkUsageEvent {
  type?: string
  sessionLevel?: boolean
  sessionId?: string
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number
  cacheCreationInputTokens?: number
  ephemeral5mInputTokens?: number
  ephemeral1hInputTokens?: number
  model?: string
  costUsd?: number
  durationMs?: number
  numTurns?: number
  serviceTier?: string
}

function readSessionIdFromCnkJsonl(path: string): string | null {
  if (!existsSync(path)) return null
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as { event?: CnkUsageEvent }
      const ev = parsed.event
      if (
        ev?.type === 'usage' &&
        ev.sessionLevel === true &&
        typeof ev.sessionId === 'string' &&
        ev.sessionId.length > 0
      ) {
        return ev.sessionId
      }
    } catch {
      // skip malformed lines
    }
  }
  return null
}

function readSessionUsageFromCnkJsonl(path: string): CnkUsageEvent | null {
  if (!existsSync(path)) return null
  let found: CnkUsageEvent | null = null
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as { event?: CnkUsageEvent }
      const ev = parsed.event
      if (ev?.type === 'usage' && ev.sessionLevel === true) {
        found = ev
      }
    } catch {
      // skip malformed lines
    }
  }
  return found
}

function readAggregateUsageFromCnkJsonl(path: string): CnkUsageEvent | null {
  if (!existsSync(path)) return null
  let found = false
  const aggregate: CnkUsageEvent = {
    type: 'usage',
    sessionLevel: true,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheCreationInputTokens: 0,
    ephemeral5mInputTokens: 0,
    ephemeral1hInputTokens: 0,
    costUsd: 0,
    numTurns: 0,
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as { event?: CnkUsageEvent }
      const ev = parsed.event
      if (ev?.type !== 'usage') continue
      found = true
      aggregate.inputTokens = Number(aggregate.inputTokens ?? 0) + Number(ev.inputTokens ?? 0)
      aggregate.outputTokens = Number(aggregate.outputTokens ?? 0) + Number(ev.outputTokens ?? 0)
      aggregate.cachedTokens = Number(aggregate.cachedTokens ?? 0) + Number(ev.cachedTokens ?? 0)
      aggregate.cacheCreationInputTokens = Number(aggregate.cacheCreationInputTokens ?? 0) + Number(ev.cacheCreationInputTokens ?? 0)
      aggregate.ephemeral5mInputTokens = Number(aggregate.ephemeral5mInputTokens ?? 0) + Number(ev.ephemeral5mInputTokens ?? 0)
      aggregate.ephemeral1hInputTokens = Number(aggregate.ephemeral1hInputTokens ?? 0) + Number(ev.ephemeral1hInputTokens ?? 0)
      aggregate.costUsd = Number(aggregate.costUsd ?? 0) + Number(ev.costUsd ?? 0)
      aggregate.numTurns = Number(aggregate.numTurns ?? 0) + Number(ev.numTurns ?? 1)
      if (typeof ev.model === 'string') aggregate.model = ev.model
      if (typeof ev.sessionId === 'string') aggregate.sessionId = ev.sessionId
      if (typeof ev.durationMs === 'number') aggregate.durationMs = Number(aggregate.durationMs ?? 0) + ev.durationMs
      if (typeof ev.serviceTier === 'string') aggregate.serviceTier = ev.serviceTier
    } catch {
      // skip malformed lines
    }
  }
  return found ? aggregate : null
}

function readCnkSubagentCwd(subagentId: string): string {
  return readCwdFromCnkJsonl(join(cnkHome(), 'subagents', `${subagentId}.jsonl`))
}

interface SessionAggregate {
  /** Per-model token totals (fix-list usage.ts:175 — was last-seen-wins). */
  perModel: Map<string, UsageTokens>
  /** Aggregated tokens across all models (preserves UsageResult.tokens shape). */
  tokens: UsageTokens
  /** Primary model (largest output_tokens share) — for the public model field. */
  primaryModel: string
  turns: number
}

function emptyTokens(): UsageTokens {
  return { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0 }
}

function readClaudeSession(sessionJsonlPath: string): SessionAggregate {
  if (!existsSync(sessionJsonlPath)) {
    throw new Error(`Claude session JSONL not found: ${sessionJsonlPath}`)
  }
  const perModel = new Map<string, UsageTokens>()
  const seen = new Set<string>()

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

    // fix-list usage.ts:175 (HIGH, seen 4×): a multi-model session (e.g.
    // haiku→sonnet fallback) was previously priced entirely at the LAST
    // seen model's rates. Track per-model token buckets here and let
    // computeCost sum across them so each turn is billed at its own rates.
    const model = message.model ?? DEFAULT_MODEL
    let bucket = perModel.get(model)
    if (!bucket) {
      bucket = emptyTokens()
      perModel.set(model, bucket)
    }

    const u = message.usage
    bucket.input += u.input_tokens ?? 0
    bucket.output += u.output_tokens ?? 0
    bucket.cacheRead += u.cache_read_input_tokens ?? 0
    bucket.cacheCreate5m += u.cache_creation?.ephemeral_5m_input_tokens ?? 0
    bucket.cacheCreate1h += u.cache_creation?.ephemeral_1h_input_tokens ?? 0
  }

  // Aggregate buckets for the public single-bucket UsageResult.tokens shape.
  const tokens = emptyTokens()
  let primaryModel = DEFAULT_MODEL
  let maxOutput = -1
  for (const [model, t] of perModel) {
    tokens.input += t.input
    tokens.output += t.output
    tokens.cacheCreate5m += t.cacheCreate5m
    tokens.cacheCreate1h += t.cacheCreate1h
    tokens.cacheRead += t.cacheRead
    if (t.output > maxOutput) {
      maxOutput = t.output
      primaryModel = model
    }
  }
  if (perModel.size === 0) primaryModel = DEFAULT_MODEL

  return { perModel, tokens, primaryModel, turns: seen.size }
}

/**
 * Per-model cost: sum each model's tokens at its own pricing tier.
 * Resolves fix-list usage.ts:175 multi-model misattribution.
 */
function computeCostMultiModel(
  perModel: Map<string, UsageTokens>,
): UsageCost {
  const cost: UsageCost = {
    input: 0,
    output: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cacheRead: 0,
    total: 0,
  }
  for (const [model, tokens] of perModel) {
    const c = computeCost(model, tokens)
    cost.input += c.input
    cost.output += c.output
    cost.cacheCreate5m += c.cacheCreate5m
    cost.cacheCreate1h += c.cacheCreate1h
    cost.cacheRead += c.cacheRead
    cost.total += c.total
  }
  return cost
}

export function computeCost(model: string, tokens: UsageTokens): UsageCost {
  return estimateBurnCost(model, {
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: tokens.cacheRead,
    cacheCreate5m: tokens.cacheCreate5m,
    cacheCreate1h: tokens.cacheCreate1h,
  })
}

/**
 * Fallback for L102: when sanitizeCwdForProjectDir produces a name that
 * doesn't match the real CC project dir (e.g. macOS symlink expansion or
 * special-char mismatch), scan every sibling dir under projectsBase for
 * <sessionId>.jsonl. Returns the first match found, or null.
 */
function findSessionJsonlInProjectsBase(
  projectsBase: string,
  sessionId: string,
): string | null {
  if (!existsSync(projectsBase)) return null
  let entries: string[]
  try {
    entries = readdirSync(projectsBase)
  } catch {
    return null
  }
  for (const entry of entries) {
    const candidate = join(projectsBase, entry, `${sessionId}.jsonl`)
    if (existsSync(candidate)) return candidate
  }
  return null
}

export interface ComputeUsageOptions {
  /** Override the cnk subagent JSONL path (test seam). */
  subagentJsonlPath?: string
  /** Override the Claude session JSONL path (test seam). */
  sessionJsonlPath?: string
  /** Override the Claude project dir (test seam). Skips sanitizer + projects-base lookup. */
  _projectDirOverride?: string
  /** Override the Claude projects base dir (test seam). Used for fallback scan. */
  _projectsBaseOverride?: string
}

export function computeUsage(subagentId: string, opts: ComputeUsageOptions = {}): UsageResult {
  const subagentJsonlPath =
    opts.subagentJsonlPath ??
    join(cnkHome(), 'subagents', `${subagentId}.jsonl`)
  const cwd =
    opts.subagentJsonlPath !== undefined
      ? readCwdFromCnkJsonl(opts.subagentJsonlPath)
      : readCnkSubagentCwd(subagentId)
  const metadata = readRunMetadataFromCnkJsonl(subagentJsonlPath)
  const cnkSessionUsage = readSessionUsageFromCnkJsonl(subagentJsonlPath)

  // B5: adapter-aware early-error. `cnk usage` derives per-message tokens
  // from the Claude SDK's session JSONL under ~/.claude/projects/. That file
  // doesn't exist for codex/gemini/opencode/antigravity runs, and the prior
  // failure mode was a confusing "no Claude session JSONL found for cwd …"
  // far down the call stack. Skip the lookup for sessionJsonlPath overrides
  // (test seam) since callers explicitly point at a file.
  if (opts.sessionJsonlPath === undefined) {
    if (metadata.agent !== null && !CLAUDE_USAGE_ADAPTERS.has(metadata.agent)) {
      const cnkUsage = cnkSessionUsage ?? readAggregateUsageFromCnkJsonl(subagentJsonlPath)
      if (cnkUsage !== null) {
        return buildUsageFromCnkSessionEvent(subagentId, cwd, metadata, cnkUsage)
      }
      throw new Error(
        `cnk usage: no usage event found for runId ${subagentId} (${metadata.agent}).`,
      )
    }
  }

  let sessionPath: string
  if (opts.sessionJsonlPath !== undefined) {
    sessionPath = opts.sessionJsonlPath
  } else {
    const projectsBase = opts._projectsBaseOverride ?? claudeProjectsBase()
    const projectDir =
      opts._projectDirOverride ??
      join(projectsBase, sanitizeCwdForProjectDir(cwd))
    // fix-list usage.ts:113/117/105 (HIGH, seen 3×/2×/MED): mtime-based
    // selection misattributes cost when multiple cnk runs share a cwd.
    // Prefer the sessionId recorded in cnk's session-level usage event
    // and fall back to mtime only if the event is absent or the file is
    // missing (older runs / pre-fix subagent JSONLs).
    const cnkSessionId = readSessionIdFromCnkJsonl(subagentJsonlPath)
    let exact = cnkSessionId
      ? findSessionJsonlBySessionId(projectDir, cnkSessionId)
      : null
    // fix-list race28 L102: sanitizeCwdForProjectDir may produce a name that
    // doesn't match the actual CC project dir (e.g. macOS symlink expansion
    // differences, colon/unicode separators, case-insensitive FS).
    // When we have a cnkSessionId but the sanitized dir is wrong (exact===null
    // and the dir is missing/empty), scan ALL sibling project dirs for the
    // session file before falling back to mtime selection.
    if (!exact && cnkSessionId && !existsSync(projectDir)) {
      exact = findSessionJsonlInProjectsBase(projectsBase, cnkSessionId)
    }
    const found = exact ?? findLatestSessionJsonl(projectDir)
    if (!found) {
      throw new Error(`no Claude session JSONL found for cwd ${cwd} (project dir: ${projectDir})`)
    }
    sessionPath = found
  }

  const sessionId = parsePath(sessionPath).name || 'unknown'
  const { perModel, tokens, primaryModel, turns } = readClaudeSession(sessionPath)
  const cost = computeCostMultiModel(perModel)
  const burn = buildBurnSummary({
    adapter: metadata.agent ?? 'unknown',
    model: primaryModel,
    routeType: 'usage',
    terminalKind: 'usage',
    tokenUsage: {
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cacheReadTokens: tokens.cacheRead,
      cacheCreate5m: tokens.cacheCreate5m,
      cacheCreate1h: tokens.cacheCreate1h,
    },
    costActual: cost,
    wallMs: metadata.wallMs,
  })

  return {
    runId: subagentId,
    cwd,
    sessionId,
    model: primaryModel,
    turns,
    tokens,
    cost,
    burn,
  }
}

function buildUsageFromCnkSessionEvent(
  subagentId: string,
  cwd: string,
  metadata: CnkRunMetadata,
  usage: CnkUsageEvent,
): UsageResult {
  const model = usage.model ?? metadata.model ?? DEFAULT_MODEL
  const tokens: UsageTokens = {
    input: Number(usage.inputTokens ?? 0),
    output: Number(usage.outputTokens ?? 0),
    cacheCreate5m: Number(usage.ephemeral5mInputTokens ?? usage.cacheCreationInputTokens ?? 0),
    cacheCreate1h: Number(usage.ephemeral1hInputTokens ?? 0),
    cacheRead: Number(usage.cachedTokens ?? 0),
  }
  const cost: UsageCost = {
    input: 0,
    output: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cacheRead: 0,
    total: typeof usage.costUsd === 'number' ? usage.costUsd : 0,
  }
  // The adapter only reports a real costUsd for tiers that expose pricing
  // (e.g. claude-code session JSONL above). Elsewhere costUsd is hardcoded
  // 0 either because the tier is genuinely free (serviceTier free-oauth) or
  // because the SDK/CLI exposes no pricing at all (codex, cursor, qwen,
  // headless-cli) — in the latter case fall through to the normalized
  // estimate so costActual isn't a misleading "free".
  const isFreeTier = usage.serviceTier !== undefined && FREE_TIER_SERVICE_TIERS.includes(usage.serviceTier)
  const hasReportedCost = typeof usage.costUsd === 'number' && usage.costUsd > 0
  const burn = buildBurnSummary({
    adapter: metadata.agent ?? 'unknown',
    model,
    routeType: 'usage',
    terminalKind: 'usage',
    tokenUsage: {
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      cacheReadTokens: tokens.cacheRead,
      cacheCreate5m: tokens.cacheCreate5m,
      cacheCreate1h: tokens.cacheCreate1h,
    },
    ...(hasReportedCost ? { costActual: cost } : {}),
    costActualIsFree: !hasReportedCost && isFreeTier,
    wallMs: metadata.wallMs,
  })

  return {
    runId: subagentId,
    cwd,
    sessionId: usage.sessionId ?? subagentId,
    model,
    turns: Number(usage.numTurns ?? 0),
    tokens,
    cost,
    burn,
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

/**
 * B5: read the `agent` field from the cnk subagent JSONL's `subagent_started`
 * event so `cnk usage` can early-error with a helpful message for adapters
 * that don't have a Claude `~/.claude/projects/<cwd>/<sessionId>.jsonl`
 * sidecar to derive per-message tokens from. Returns null if the field is
 * absent (older JSONLs pre-dating the agent-recorded shape).
 */
const CLAUDE_USAGE_ADAPTERS: ReadonlySet<string> = new Set([
  'claude-code',
])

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
