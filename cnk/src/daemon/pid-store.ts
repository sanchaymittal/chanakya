import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'

export interface SubagentPid { subagentId: string; pid: number; adapter: string; startedAt: number }

function open(): Database.Database {
  const db = new Database(dbPath())
  db.exec(`CREATE TABLE IF NOT EXISTS subagent_pids (
    subagent_id TEXT PRIMARY KEY,
    pid INTEGER NOT NULL,
    adapter TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`)
  return db
}

export function recordSubagent(rec: SubagentPid): void {
  const db = open()
  try { db.prepare('INSERT OR REPLACE INTO subagent_pids VALUES (?, ?, ?, ?)').run(rec.subagentId, rec.pid, rec.adapter, rec.startedAt) }
  finally { db.close() }
}

export function removeSubagent(subagentId: string): void {
  const db = open()
  try { db.prepare('DELETE FROM subagent_pids WHERE subagent_id = ?').run(subagentId) }
  finally { db.close() }
}

export function listLiveSubagents(isAlive: (pid: number) => boolean): SubagentPid[] {
  const db = open()
  try {
    const rows = db.prepare('SELECT subagent_id as subagentId, pid, adapter, started_at as startedAt FROM subagent_pids').all() as SubagentPid[]
    return rows.filter((r) => isAlive(r.pid))
  } finally { db.close() }
}
