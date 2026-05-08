import { removeSubagent } from './pid-store.js'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { dbPath, jsonlDir } from '../client/paths.js'
import { appendEvent, TERMINAL_TYPES } from '../subagent-store.js'

export interface ReAttachOptions {
  isAlive?: (pid: number) => boolean
  /** Optional hook called for each subagentId that had no live pid AND no
   * terminal in JSONL — re-attach has just written a synthetic terminal
   * for it. Used for logging in cli/daemon-cmd.ts. */
  sealCrashed: (subagentId: string) => Promise<void>
}

function defaultIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** Read the last JSON line of subagents/<id>.jsonl. Returns null if the
 * file doesn't exist or is empty. */
function readLastEvent(subagentId: string): { event?: { type?: string } } | null {
  const file = path.join(jsonlDir(), `${subagentId}.jsonl`)
  if (!fs.existsSync(file)) return null
  try {
    const buf = fs.readFileSync(file, 'utf8')
    if (buf.length === 0) return null
    const lines = buf.split('\n').filter((l) => l.length > 0)
    const last = lines[lines.length - 1]
    if (!last) return null
    return JSON.parse(last) as { event?: { type?: string } }
  } catch {
    return null
  }
}

function hasTerminalInJsonl(subagentId: string): boolean {
  const last = readLastEvent(subagentId)
  if (!last || !last.event || !last.event.type) return false
  return TERMINAL_TYPES.has(last.event.type)
}

export async function reAttachSubagents(opts: ReAttachOptions): Promise<{ alive: string[]; sealed: string[] }> {
  const isAlive = opts.isAlive ?? defaultIsAlive
  const db = new Database(dbPath())
  db.exec(`CREATE TABLE IF NOT EXISTS subagent_pids (
    subagent_id TEXT PRIMARY KEY, pid INTEGER NOT NULL, adapter TEXT NOT NULL, started_at INTEGER NOT NULL)`)
  const all = db.prepare('SELECT subagent_id as subagentId, pid FROM subagent_pids').all() as Array<{ subagentId: string; pid: number }>
  db.close()
  const alive: string[] = []
  const sealed: string[] = []
  for (const row of all) {
    if (isAlive(row.pid)) { alive.push(row.subagentId); continue }
    // Spec §6.2: dead pid → if no terminal in JSONL, write synthetic.
    // sealCrashed only fires when we wrote a synthetic terminal (per JSDoc
    // contract on ReAttachOptions); skip the hook when the subagent had
    // already written its own terminal before crashing.
    if (!hasTerminalInJsonl(row.subagentId)) {
      let appended = false
      try {
        appendEvent(row.subagentId, {
          type: 'error',
          kind: 'unknown',
          message: 'daemon-crash-recovery: subagent process died without writing terminal',
          retryable: false,
        })
        sealed.push(row.subagentId)
        appended = true
      } catch { /* JSONL append failed; skip — operator can diagnose via re-run */ }
      if (appended) await opts.sealCrashed(row.subagentId)
    }
    removeSubagent(row.subagentId)
  }
  return { alive, sealed }
}
