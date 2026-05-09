import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import { dbPath, isValidSubagentId } from './paths.js'
import type { SubagentPid } from './types.js'

export function listLiveSubagents(isAlive: (pid: number) => boolean): SubagentPid[] {
  const path = dbPath()
  if (!existsSync(path)) return []
  let db: Database.Database
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
  } catch {
    return []
  }
  try {
    const rows = db
      .prepare(
        'SELECT subagent_id as subagentId, pid, adapter, started_at as startedAt FROM subagent_pids ORDER BY started_at ASC',
      )
      .all() as SubagentPid[]
    return rows.filter((r) => isValidSubagentId(r.subagentId) && isAlive(r.pid))
  } catch {
    return []
  } finally {
    db.close()
  }
}

export function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
