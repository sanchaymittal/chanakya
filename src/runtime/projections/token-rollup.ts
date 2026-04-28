/**
 * tokenRollup — aggregate token usage per agent, per task, and as a grand total.
 *
 * Source events:
 *   `token_usage` — payload expected shape:
 *     { agent?: string; taskId?: string; input: number; output: number; cached?: number }
 *
 * PRODUCER NOTE: As of Phase 38, token data is written directly to the SQLite
 * `token_usage` table via `insertTokenUsage` (harness.ts, report-tokens.ts) and
 * does NOT flow through the event log. This projection is ready to consume
 * `token_usage` events once the producer wires `session.append('token_usage', …)`
 * alongside the SQL write. Until then, `tokenRollup(events)` will return zero totals
 * for a real run — it is only exercised by synthetic test fixtures. Migration to
 * dual-write (SQL + event) is a producer-side change and can be done in a follow-up PR.
 *
 * Pure function — no side effects, no I/O.
 */

import type { ProjectionEvent } from './types'

export interface TokenBucket {
  input: number
  output: number
  cached: number
}

export interface TokenRollup {
  /** Aggregated tokens per agent (source string). */
  byAgent: Record<string, TokenBucket>
  /** Aggregated tokens per taskId. */
  byTask: Record<string, TokenBucket>
  /** Grand total across all agents and tasks. */
  total: TokenBucket
}

function emptyBucket(): TokenBucket {
  return { input: 0, output: 0, cached: 0 }
}

function addTokens(bucket: TokenBucket, input: number, output: number, cached: number): void {
  bucket.input += input
  bucket.output += output
  bucket.cached += cached
}

/**
 * Compute token rollup from a stream of ProjectionEvents.
 *
 * Reads `token_usage` events. All other event types are ignored.
 *
 * Pure function — no side effects, no I/O.
 */
export function tokenRollup(events: ProjectionEvent[]): TokenRollup {
  const byAgent: Record<string, TokenBucket> = {}
  const byTask: Record<string, TokenBucket> = {}
  const total = emptyBucket()

  for (const ev of events) {
    if (ev.type !== 'token_usage') continue
    const p = ev.payload as Record<string, unknown> | null | undefined
    if (!p) continue

    const agent = (p.agent as string | undefined) ?? 'unknown'
    const taskId = (p.taskId as string | undefined) ?? (ev.threadId ?? undefined)
    const input = Number(p.input ?? 0)
    const output = Number(p.output ?? 0)
    const cached = Number(p.cached ?? 0)

    // Per-agent
    if (!byAgent[agent]) byAgent[agent] = emptyBucket()
    addTokens(byAgent[agent]!, input, output, cached)

    // Per-task
    if (taskId) {
      if (!byTask[taskId]) byTask[taskId] = emptyBucket()
      addTokens(byTask[taskId]!, input, output, cached)
    }

    // Grand total
    addTokens(total, input, output, cached)
  }

  return { byAgent, byTask, total }
}
