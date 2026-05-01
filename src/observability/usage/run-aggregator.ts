/**
 * Chanakya run aggregator — joins chanakya SQLite events with per-provider session parsers
 * to produce ChanakyaRunUsage[] with per-attempt cost and token breakdowns.
 */

import path from 'path'
import os from 'os'
import { listRuns, getEventsSince, getRunTokenSummary } from '../../memory/sqlite'
import type { RunRow, EventRow } from '../../memory/sqlite'
import { claude } from './providers/claude'
import { gemini } from './providers/gemini'
import { opencode } from './providers/opencode'
import { antigravity } from './providers/antigravity'
import type { Provider, ParsedProviderCall } from './providers/types'

export type AgentOutcome =
  | 'task_complete'
  | 'task_failed'
  | 'salvage_skipped'
  | 'idle_killed'
  | 'unknown'

export type AgentAttempt = {
  agent: string
  model: string
  attemptNumber: number
  startedAt: string
  endedAt: string
  outcome: AgentOutcome
  costUSD: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  cacheCreationTokens: number
  toolCallCount: number
  durationMs: number
}

export type ChanakyaRunUsage = {
  runId: string
  intent: string
  startedAt: string
  endedAt: string | null
  state: string
  attempts: AgentAttempt[]
  totalCostUSD: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCachedTokens: number
}

const PROVIDERS: Provider[] = [claude, gemini, opencode, antigravity]

const PROVIDER_BY_AGENT: Record<string, Provider> = {
  'claude-code': claude,
  'gemini': gemini,
  'opencode': opencode,
  'antigravity': antigravity,
}

/** Outcome events that terminate an attempt */
const TERMINAL_TYPES = new Set([
  'task_complete',
  'task_failed',
  'task:failed',
  'salvage:skipped',
  'run_complete',
])

function classifyOutcome(type: string): AgentOutcome {
  if (type === 'task_complete') return 'task_complete'
  if (type === 'task_failed' || type === 'task:failed') return 'task_failed'
  if (type === 'salvage:skipped') return 'salvage_skipped'
  return 'unknown'
}

type RawAttempt = {
  agentName: string
  startedAt: string
  endedAt: string
  outcome: AgentOutcome
  toolCallCount: number
}

/**
 * Parse agent attempts from a run's events array.
 * Returns attempts in order: each `agent_started` starts an attempt, the next terminal event ends it.
 */
function parseAttempts(events: EventRow[]): RawAttempt[] {
  const attempts: RawAttempt[] = []
  let currentAgent: string | null = null
  let currentStart: string | null = null
  let toolCallCount = 0

  for (const ev of events) {
    let payload: Record<string, unknown> = {}
    try { payload = JSON.parse(ev.payload) } catch { /* ignore */ }

    if (ev.type === 'agent_started') {
      // Close any open attempt first (shouldn't happen in normal flow but be safe)
      if (currentAgent && currentStart) {
        attempts.push({
          agentName: currentAgent,
          startedAt: currentStart,
          endedAt: ev.ts,
          outcome: 'unknown',
          toolCallCount,
        })
      }
      currentAgent = (payload.agent as string) ?? 'unknown'
      currentStart = (payload.ts as string) || ev.ts
      toolCallCount = 0
    } else if (ev.type === 'tool_call') {
      toolCallCount++
    } else if (TERMINAL_TYPES.has(ev.type) && currentAgent && currentStart) {
      attempts.push({
        agentName: currentAgent,
        startedAt: currentStart,
        endedAt: ev.ts,
        outcome: classifyOutcome(ev.type),
        toolCallCount,
      })
      currentAgent = null
      currentStart = null
      toolCallCount = 0
    }
  }

  // Close any unterminated attempt (run still executing or crashed)
  if (currentAgent && currentStart) {
    attempts.push({
      agentName: currentAgent,
      startedAt: currentStart,
      endedAt: new Date().toISOString(),
      outcome: 'unknown',
      toolCallCount,
    })
  }

  return attempts
}

/**
 * Compute the chanakya project path hash that Claude uses to index sessions.
 * Claude stores sessions under ~/.claude/projects/<hash>/ where <hash> is the
 * absolute project path with slashes replaced by dashes.
 */
function claudeProjectHash(projectRoot: string): string {
  return projectRoot.replace(/\//g, '-')
}

/**
 * Given a runId, compute what the Claude sub-agent's worktree path would be.
 * Sub-agents run in .chanakya/worktrees/<runId>/ relative to the repo root.
 */
function worktreePath(repoRoot: string, runId: string): string {
  return path.join(repoRoot, '.chanakya', 'worktrees', runId)
}

/** Collect all provider calls for a time window, keyed by provider name */
async function collectProviderCalls(
  agentName: string,
  startedAt: string,
  endedAt: string,
  repoRoot: string,
  runId: string,
  seenKeys: Set<string>,
): Promise<ParsedProviderCall[]> {
  const provider = PROVIDER_BY_AGENT[agentName]
  if (!provider) return []

  const windowStart = new Date(startedAt)
  const windowEnd = new Date(endedAt)
  if (isNaN(windowStart.getTime()) || isNaN(windowEnd.getTime())) return []

  const calls: ParsedProviderCall[] = []

  try {
    // For Claude: look in both main project dir and the sub-agent worktree dir
    // Sub-agents write sessions keyed by their cwd (the worktree path)
    let sources = await provider.discoverSessions()

    // Also check the worktree-specific project hash for Claude
    if (agentName === 'claude-code') {
      const wtPath = worktreePath(repoRoot, runId)
      const wtHash = claudeProjectHash(wtPath)
      const projectsDir = path.join(os.homedir(), '.claude', 'projects')
      const wtSources = await provider.discoverSessions(os.homedir()).catch(() => [])
      // Filter to only the worktree-hash project
      const filtered = wtSources.filter(s => s.project === wtHash || s.project.includes(runId))
      if (filtered.length > 0) sources = filtered
    }

    for (const source of sources) {
      const parser = provider.createSessionParser(source, seenKeys)
      for await (const call of parser.parse()) {
        const callTs = new Date(call.timestamp)
        if (isNaN(callTs.getTime())) continue
        // Time-window filter: call must fall within attempt window
        if (callTs >= windowStart && callTs <= windowEnd) {
          calls.push(call)
        }
      }
    }
  } catch {
    // Provider errors are non-fatal
  }

  return calls
}

function sumCalls(calls: ParsedProviderCall[]): {
  costUSD: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  cacheCreationTokens: number
  model: string
} {
  let costUSD = 0
  let inputTokens = 0
  let outputTokens = 0
  let cachedTokens = 0
  let reasoningTokens = 0
  let cacheCreationTokens = 0
  let model = ''

  for (const c of calls) {
    costUSD += c.costUSD
    inputTokens += c.inputTokens
    outputTokens += c.outputTokens
    cachedTokens += c.cachedInputTokens
    reasoningTokens += c.reasoningTokens
    cacheCreationTokens += c.cacheCreationInputTokens
    if (!model && c.model) model = c.model
  }

  return { costUSD, inputTokens, outputTokens, cachedTokens, reasoningTokens, cacheCreationTokens, model }
}

export interface AggregateOptions {
  /** Filter to runs started on or after this date */
  since?: Date
  /** Maximum number of runs to return (newest first) */
  limit?: number
  /** Repository root for deriving worktree paths (default: cwd) */
  repoRoot?: string
}

/**
 * Main entry point: returns chanakya runs with per-attempt token + cost attribution.
 */
export async function aggregateUsage(opts: AggregateOptions = {}): Promise<ChanakyaRunUsage[]> {
  const { since, limit = 20, repoRoot = process.cwd() } = opts

  let runs: RunRow[] = listRuns()
  if (since) {
    runs = runs.filter(r => new Date(r.created_at) >= since)
  }
  runs = runs.slice(0, limit)

  const seenKeys = new Set<string>()
  const results: ChanakyaRunUsage[] = []

  for (const run of runs) {
    const events = getEventsSince(run.id, 0)
    const rawAttempts = parseAttempts(events)

    const attempts: AgentAttempt[] = []

    for (let i = 0; i < rawAttempts.length; i++) {
      const ra = rawAttempts[i]!
      const calls = await collectProviderCalls(
        ra.agentName,
        ra.startedAt,
        ra.endedAt,
        repoRoot,
        run.id,
        seenKeys,
      )

      const sums = sumCalls(calls)

      // Fallback to SQLite token_usage if provider found no calls
      let fallbackCost = 0
      let fallbackInput = 0
      let fallbackOutput = 0
      let fallbackCached = 0
      if (calls.length === 0) {
        try {
          const tokenSummary = getRunTokenSummary(run.id)
          if (tokenSummary) {
            // Distribute summary evenly across attempts if we have no per-attempt breakdown
            const count = rawAttempts.length || 1
            fallbackInput = Math.round(tokenSummary.input_tokens / count)
            fallbackOutput = Math.round(tokenSummary.output_tokens / count)
            fallbackCached = Math.round(tokenSummary.cached_tokens / count)
          }
        } catch { /* non-fatal */ }
      }

      const startMs = new Date(ra.startedAt).getTime()
      const endMs = new Date(ra.endedAt).getTime()

      attempts.push({
        agent: ra.agentName,
        model: sums.model || 'unknown',
        attemptNumber: i + 1,
        startedAt: ra.startedAt,
        endedAt: ra.endedAt,
        outcome: ra.outcome,
        costUSD: sums.costUSD + fallbackCost,
        inputTokens: sums.inputTokens || fallbackInput,
        outputTokens: sums.outputTokens || fallbackOutput,
        cachedTokens: sums.cachedTokens || fallbackCached,
        reasoningTokens: sums.reasoningTokens,
        cacheCreationTokens: sums.cacheCreationTokens,
        toolCallCount: ra.toolCallCount,
        durationMs: isNaN(startMs) || isNaN(endMs) ? 0 : endMs - startMs,
      })
    }

    const totalCostUSD = attempts.reduce((s, a) => s + a.costUSD, 0)
    const totalInputTokens = attempts.reduce((s, a) => s + a.inputTokens, 0)
    const totalOutputTokens = attempts.reduce((s, a) => s + a.outputTokens, 0)
    const totalCachedTokens = attempts.reduce((s, a) => s + a.cachedTokens, 0)

    const firstEvent = events[0]
    const lastEvent = events[events.length - 1]
    const startedAt = firstEvent?.ts ?? run.created_at
    const endedAt = run.state === 'executing' ? null : (lastEvent?.ts ?? run.updated_at)

    results.push({
      runId: run.id,
      intent: run.intent,
      startedAt,
      endedAt,
      state: run.state,
      attempts,
      totalCostUSD,
      totalInputTokens,
      totalOutputTokens,
      totalCachedTokens,
    })
  }

  return results
}

/**
 * Aggregate by period shorthand for the TUI period selector.
 */
export async function aggregateByPeriod(
  period: 'today' | '7d' | '30d' | 'month' | 'all',
  repoRoot?: string,
): Promise<ChanakyaRunUsage[]> {
  const now = new Date()
  let since: Date | undefined

  switch (period) {
    case 'today': {
      since = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      break
    }
    case '7d': {
      since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      break
    }
    case '30d': {
      since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
      break
    }
    case 'month': {
      since = new Date(now.getFullYear(), now.getMonth(), 1)
      break
    }
    case 'all':
    default:
      since = undefined
  }

  return aggregateUsage({ since, limit: 200, repoRoot })
}
