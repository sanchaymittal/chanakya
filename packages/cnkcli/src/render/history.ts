import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { jsonlDir, isValidSubagentId } from './paths.js'
import { tailEvents, lastEventTs, firstEventTs } from './phase.js'
import { listLiveSubagents, defaultIsAlive } from './pids.js'
import { getIntent } from './intent.js'
import type { AgentEvent, HistoryRow, HistoryPhase } from './types.js'

export const MAX_HISTORY = 20

export function derivePhaseFromEvents(events: AgentEvent[]): HistoryPhase {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'done') return 'done'
    if (e.type === 'error') {
      // cnk adapters emit cancellation as {type:'error', message:'cancelled'}.
      // Verified against packages/cnk/src/adapters/{codex,opencode,antigravity}.ts.
      if (e.message === 'cancelled') return 'cancelled'
      return 'error'
    }
  }
  // 'running' is reserved for symmetry with the HistoryPhase type union but is
  // not currently derivable from JSONL tail alone (active subagents come from
  // useSubagents/DB). Entries without a terminal event are treated as 'unknown'
  // (likely crashed/orphaned).
  return 'unknown'
}

export function listHistorySubagents(limit = MAX_HISTORY): HistoryRow[] {
  const dir = jsonlDir()

  // Cross-reference live subagents from DB to exclude currently running ones.
  // (derivePhaseFromEvents cannot distinguish "running" from "unknown" from
  // JSONL tail alone — the previous if (phase === 'running') guard was dead.)
  const activeIds = new Set(
    listLiveSubagents(defaultIsAlive).map((r) => r.subagentId),
  )

  let entries: { id: string; mtimeMs: number }[]
  try {
    entries = readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => n.slice(0, -'.jsonl'.length))
      .filter(isValidSubagentId)
      .filter((id) => !activeIds.has(id))
      .map((id) => {
        try {
          return { id, mtimeMs: statSync(join(dir, `${id}.jsonl`)).mtimeMs }
        } catch {
          return null
        }
      })
      .filter((x): x is { id: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
  } catch {
    return []
  }

  const rows: HistoryRow[] = []
  for (const { id, mtimeMs } of entries) {
    const events = tailEvents(id)
    const phase = derivePhaseFromEvents(events)
    const startedEvt = events.find((e) => e.type === 'subagent_started') as
      | { agent?: string; intent?: string }
      | undefined
    const adapter = startedEvt?.agent ?? 'unknown'

    // wallSec from first JSONL line's ts (not file mtime — fixes wallSec ≈ 0
    // bug flagged in PR #422 review).
    const firstTs = firstEventTs(id)
    const startedAt = firstTs ? Date.parse(firstTs) : mtimeMs
    const last = lastEventTs(id)
    const wallSec = last
      ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
      : 0

    const intent = getIntent(id, mtimeMs) ?? startedEvt?.intent
    rows.push({ subagentId: id, adapter, phase, startedAt, lastEventTs: last, wallSec, intent })
    if (rows.length >= limit) break
  }
  return rows
}
