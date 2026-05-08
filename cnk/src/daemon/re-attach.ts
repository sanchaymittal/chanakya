import { removeSubagent } from './pid-store.js'
import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'

export interface ReAttachOptions {
  isAlive?: (pid: number) => boolean
  sealCrashed: (subagentId: string) => Promise<void>
}

function defaultIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function reAttachSubagents(opts: ReAttachOptions): Promise<{ alive: string[] }> {
  const isAlive = opts.isAlive ?? defaultIsAlive
  const db = new Database(dbPath())
  db.exec(`CREATE TABLE IF NOT EXISTS subagent_pids (
    subagent_id TEXT PRIMARY KEY, pid INTEGER NOT NULL, adapter TEXT NOT NULL, started_at INTEGER NOT NULL)`)
  const all = db.prepare('SELECT subagent_id as subagentId, pid FROM subagent_pids').all() as Array<{ subagentId: string; pid: number }>
  db.close()
  const alive: string[] = []
  for (const row of all) {
    if (isAlive(row.pid)) { alive.push(row.subagentId); continue }
    await opts.sealCrashed(row.subagentId)
    removeSubagent(row.subagentId)
  }
  return { alive }
}
