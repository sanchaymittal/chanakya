import fs from 'node:fs'
import path from 'node:path'
import { getPidStore } from '@sanchaymittal/cnk-event'
import { subagentsDir } from '@sanchaymittal/cnk-runtime'
import { appendEvent, TERMINAL_TYPES } from '@sanchaymittal/cnk-storage'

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
  const file = path.join(subagentsDir(), `${subagentId}.jsonl`)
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
  // By the time re-attach runs, daemon/index.ts has already called bootStores().
  // Use the singleton to avoid double-booting.
  const pidStore = getPidStore()
  const all = pidStore.list()
  const alive: string[] = []
  const sealed: string[] = []
  for (const row of all) {
    if (isAlive(row.pid)) { alive.push(row.subagent_id); continue }
    // Spec §6.2: dead pid → if no terminal in JSONL, write synthetic.
    // sealCrashed only fires when we wrote a synthetic terminal (per JSDoc
    // contract on ReAttachOptions); skip the hook when the subagent had
    // already written its own terminal before crashing.
    if (!hasTerminalInJsonl(row.subagent_id)) {
      let appended = false
      try {
        appendEvent(row.subagent_id, {
          type: 'error',
          kind: 'unknown',
          message: 'daemon-crash-recovery: subagent process died without writing terminal',
          retryable: false,
        })
        sealed.push(row.subagent_id)
        appended = true
      } catch { /* JSONL append failed; skip — operator can diagnose via re-run */ }
      if (appended) await opts.sealCrashed(row.subagent_id)
    }
    await pidStore.remove(row.subagent_id)
  }
  return { alive, sealed }
}
