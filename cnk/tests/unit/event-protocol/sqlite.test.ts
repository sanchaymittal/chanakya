import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, closeDb } from '../../../src/event-protocol/sqlite.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-sqlite-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sqlite', () => {
  it('opens db and creates subscriptions + subscription_seq tables', () => {
    const db = openDb()
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
    const names = tables.map(t => t.name)
    expect(names).toContain('subscriptions')
    expect(names).toContain('subscription_seq')
  })

  it('has the v1 restriction CHECK on subscriptions (binary + signed forbidden)', () => {
    const db = openDb()
    const cols = db.prepare("PRAGMA table_info(subscriptions)").all() as { name: string }[]
    const colNames = cols.map(c => c.name)
    expect(colNames).toContain('signed')
    expect(colNames).toContain('mode')
    expect(() =>
      db.prepare(
        "INSERT INTO subscriptions(sub_id, filter, target_json, mode, signed, one_shot, signing_key, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run('sub_x', 'x = 1', '{}', 'binary', 1, 0, Buffer.alloc(48), '2026-05-08T00:00:00Z')
    ).toThrow()
  })

  it('is idempotent — calling openDb twice returns same connection', () => {
    const db1 = openDb()
    const db2 = openDb()
    expect(db1).toBe(db2)
  })
})
