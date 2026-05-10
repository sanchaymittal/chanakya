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

  const UUID_A = '11111111-1111-4111-8111-111111111111'
  const UUID_B = '22222222-2222-4222-8222-222222222222'
  const UUID_C = '33333333-3333-4333-8333-333333333333'

  it('reads rows and applies liveness predicate', () => {
    seed([
      { id: UUID_A, pid: 100, adapter: 'claude-code', ts: 1000 },
      { id: UUID_B, pid: 200, adapter: 'codex', ts: 2000 },
      { id: UUID_C, pid: 300, adapter: 'gemini', ts: 3000 },
    ])
    const live = listLiveSubagents((pid) => pid !== 200)
    expect(live.map((r) => r.subagentId).sort()).toEqual([UUID_A, UUID_C])
  })

  it('filters rows with malformed (non-UUID) subagent_id', () => {
    seed([
      { id: UUID_A, pid: 100, adapter: 'codex', ts: 1000 },
      { id: '../../etc/passwd', pid: 200, adapter: 'codex', ts: 2000 },
      { id: 'abc', pid: 300, adapter: 'codex', ts: 3000 },
    ])
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_A])
  })

  it('returns rows in started_at ASC order', () => {
    seed([
      { id: UUID_C, pid: 300, adapter: 'gemini', ts: 3000 },
      { id: UUID_A, pid: 100, adapter: 'claude-code', ts: 1000 },
      { id: UUID_B, pid: 200, adapter: 'codex', ts: 2000 },
    ])
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_A, UUID_B, UUID_C])
  })

  it('returns [] on malformed db (graceful)', () => {
    writeFileSync(join(tmp, 'cnk.db'), 'not a db')
    expect(listLiveSubagents(() => true)).toEqual([])
  })
})
