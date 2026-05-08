import { openDb } from './sqlite.js'

const _mem = new Map<string, number>()

export function nextSeq(subject: string): number {
  let cur = _mem.get(subject)
  if (cur === undefined) {
    const db = openDb()
    const row = db.prepare(`SELECT last_seq FROM subagent_seq WHERE subject = ?`).get(subject) as { last_seq: number } | undefined
    cur = row?.last_seq ?? 0
  }
  const next = cur + 1
  _mem.set(subject, next)
  const db = openDb()
  db.prepare(`
    INSERT INTO subagent_seq(subject, last_seq) VALUES (?, ?)
    ON CONFLICT(subject) DO UPDATE SET last_seq = excluded.last_seq
  `).run(subject, next)
  return next
}

export function rewindSeq(subject: string, prev: number): void {
  _mem.set(subject, prev)
  const db = openDb()
  db.prepare(`UPDATE subagent_seq SET last_seq = ? WHERE subject = ?`).run(prev, subject)
}

export function _resetSequencerForTests(): void {
  _mem.clear()
}
