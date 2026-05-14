import { readFileSync } from 'node:fs'
import { cnkHome, isValidSubagentId } from './paths.js'
import { join } from 'node:path'
import type { SubagentPid } from './types.js'

interface PidRec {
  subagent_id: string
  pid: number
  adapter: string
  started_at: string
}

function readProjection(): Map<string, PidRec> {
  const projection = new Map<string, PidRec>()
  const home = cnkHome()

  // 1. Load snapshot (may not exist on fresh daemon)
  try {
    const snap = JSON.parse(readFileSync(join(home, 'pids.snap.json'), 'utf8')) as {
      projection: PidRec[]
    }
    for (const r of snap.projection) projection.set(r.subagent_id, r)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  // 2. Tail-replay pids.jsonl since snapshot
  try {
    const tail = readFileSync(join(home, 'pids.jsonl'), 'utf8')
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue
      try {
        const rec = JSON.parse(line) as {
          op: string
          subagent_id: string
          pid: number
          adapter: string
          started_at: string
        }
        if (rec.op === 'record') {
          projection.set(rec.subagent_id, {
            subagent_id: rec.subagent_id,
            pid: rec.pid,
            adapter: rec.adapter,
            started_at: rec.started_at,
          })
        } else if (rec.op === 'remove') {
          projection.delete(rec.subagent_id)
        }
      } catch {
        /* tolerate partial/truncated lines */
      }
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    /* no log yet — ok */
  }

  return projection
}

export function listLiveSubagents(isAlive: (pid: number) => boolean): SubagentPid[] {
  const projection = readProjection()

  // Map snake_case JSONL records to camelCase SubagentPid; sort by started_at ASC
  const rows: SubagentPid[] = Array.from(projection.values())
    .filter((r) => isValidSubagentId(r.subagent_id))
    .sort((a, b) => a.started_at.localeCompare(b.started_at))
    .map((r) => ({
      subagentId: r.subagent_id,
      pid: r.pid,
      adapter: r.adapter,
      startedAt: Date.parse(r.started_at),
    }))

  return rows.filter((r) => isAlive(r.pid))
}

export function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
