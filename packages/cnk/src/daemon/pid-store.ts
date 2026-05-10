import { openDb } from '../event-protocol/sqlite.js'

export interface SubagentPid { subagentId: string; pid: number; adapter: string; startedAt: number }

// Schema for subagent_pids is now part of the shared openDb() SCHEMA_SQL
// (packages/cnk/src/event-protocol/sqlite.ts) so it runs once at daemon start.

export function recordSubagent(rec: SubagentPid): void {
  openDb().prepare('INSERT OR REPLACE INTO subagent_pids VALUES (?, ?, ?, ?)').run(rec.subagentId, rec.pid, rec.adapter, rec.startedAt)
}

export function removeSubagent(subagentId: string): void {
  openDb().prepare('DELETE FROM subagent_pids WHERE subagent_id = ?').run(subagentId)
}

export function listLiveSubagents(isAlive: (pid: number) => boolean): SubagentPid[] {
  const rows = openDb().prepare('SELECT subagent_id as subagentId, pid, adapter, started_at as startedAt FROM subagent_pids').all() as SubagentPid[]
  return rows.filter((r) => isAlive(r.pid))
}
