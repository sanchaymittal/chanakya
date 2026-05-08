import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'
import fs from 'node:fs'

export interface StatusCliOptions { writeOut?: (s: string) => void }

export async function runStatusCli(_argv: string[], opts: StatusCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  if (!fs.existsSync(dbPath())) { writeOut('no runs yet\n'); return 0 }
  const db = new Database(dbPath(), { readonly: true })
  try {
    const rows = db.prepare('SELECT subagent_id, pid, adapter, started_at FROM subagent_pids ORDER BY started_at DESC LIMIT 20').all() as Array<{ subagent_id: string; pid: number; adapter: string; started_at: number }>
    for (const r of rows) writeOut(`${r.subagent_id}\t${r.adapter}\t${new Date(r.started_at).toISOString()}\n`)
    if (rows.length === 0) writeOut('no live runs\n')
  } catch { writeOut('no live runs\n') }
  finally { db.close() }
  return 0
}
