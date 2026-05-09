import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listLiveSubagents } from '../src/pids.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cnk-statusline-pids-'))
  mkdirSync(join(tmp, 'subagents'), { recursive: true })
  process.env.CNK_HOME = tmp
})

afterEach(() => {
  delete process.env.CNK_HOME
  rmSync(tmp, { recursive: true, force: true })
})

function seed(rows: Array<{ id: string; pid: number; adapter: string; ts: number }>): void {
  const db = new Database(join(tmp, 'cnk.db'))
  db.exec(`CREATE TABLE subagent_pids (
    subagent_id TEXT PRIMARY KEY,
    pid INTEGER NOT NULL,
    adapter TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`)
  const stmt = db.prepare('INSERT INTO subagent_pids VALUES (?, ?, ?, ?)')
  for (const r of rows) stmt.run(r.id, r.pid, r.adapter, r.ts)
  db.close()
}

describe('listLiveSubagents', () => {
  it('returns [] when db missing', () => {
    expect(listLiveSubagents(() => true)).toEqual([])
  })

  it('reads rows and applies liveness predicate', () => {
    seed([
      { id: 'a', pid: 100, adapter: 'claude-code', ts: 1000 },
      { id: 'b', pid: 200, adapter: 'codex', ts: 2000 },
      { id: 'c', pid: 300, adapter: 'gemini', ts: 3000 },
    ])
    const live = listLiveSubagents((pid) => pid !== 200)
    expect(live.map((r) => r.subagentId).sort()).toEqual(['a', 'c'])
  })

  it('returns [] on malformed db (graceful)', () => {
    writeFileSync(join(tmp, 'cnk.db'), 'not a db')
    expect(listLiveSubagents(() => true)).toEqual([])
  })
})
