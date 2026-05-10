import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

describe('loadSubagents', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-subs-'))
    process.env.CNK_HOME = dir
    mkdirSync(path.join(dir, 'subagents'), { recursive: true })
    const db = new Database(path.join(dir, 'cnk.db'))
    db.exec(
      `CREATE TABLE subagent_pids (subagent_id TEXT, pid INTEGER, adapter TEXT, started_at INTEGER)`,
    )
    db.prepare(`INSERT INTO subagent_pids VALUES (?, ?, ?, ?)`).run(
      '11111111-1111-4111-8111-111111111111',
      99999,
      'claude-code',
      Date.now() - 5000,
    )
    db.prepare(`INSERT INTO subagent_pids VALUES (?, ?, ?, ?)`).run(
      '22222222-2222-4222-8222-222222222222',
      99998,
      'codex',
      Date.now() - 3000,
    )
    db.close()
    writeFileSync(
      path.join(dir, 'subagents', '11111111-1111-4111-8111-111111111111.jsonl'),
      `{"id":1,"ts":"${new Date().toISOString()}","event":{"type":"subagent_started","agent":"claude-code","cwd":"${dir}"}}\n`,
    )
    writeFileSync(
      path.join(dir, 'subagents', '22222222-2222-4222-8222-222222222222.jsonl'),
      `{"id":1,"ts":"${new Date().toISOString()}","event":{"type":"subagent_started","agent":"codex","cwd":"${dir}"}}\n`,
    )
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns no rows when none alive', () => {
    const rows = loadSubagents(
      () => false,
      () => Date.now(),
    )
    expect(rows).toEqual([])
  })

  it('returns one row per live pid with phase + wall', () => {
    const rows = loadSubagents(
      () => true,
      () => Date.now(),
    )
    expect(rows.length).toBe(2)
    expect(rows[0].adapter).toBe('claude-code')
    expect(rows[0].wallSec).toBeGreaterThanOrEqual(4)
    expect(rows[0].phase).toBe('thinking') // no events past subagent_started
  })
})
