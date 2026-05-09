import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runStatusline } from '../src/cli.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cnk-statusline-cli-'))
  mkdirSync(join(tmp, 'subagents'), { recursive: true })
  process.env.CNK_HOME = tmp
})

afterEach(() => {
  delete process.env.CNK_HOME
  rmSync(tmp, { recursive: true, force: true })
})

function seedDb(rows: Array<{ id: string; pid: number; adapter: string; ts: number }>): void {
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

function seedJsonl(id: string, cwd: string, extra: object[] = []): void {
  const lines: string[] = []
  lines.push(
    JSON.stringify({
      id: 1,
      ts: '2026-05-10T00:00:00Z',
      event: { type: 'subagent_started', agent: 'x', cwd },
    }),
  )
  let i = 2
  for (const ev of extra) {
    lines.push(JSON.stringify({ id: i++, ts: '2026-05-10T00:00:01Z', event: ev }))
  }
  writeFileSync(join(tmp, 'subagents', `${id}.jsonl`), lines.join('\n') + '\n')
}

describe('runStatusline', () => {
  it('emits empty when no db', async () => {
    const out = await runStatusline({
      stdinJson: { workspace: { current_dir: '/repo' } },
      isAlive: () => true,
      now: () => 1700000000000,
    })
    expect(out).toBe('')
  })

  const UUID_A = '11111111-1111-4111-8111-111111111111'
  const UUID_B = '22222222-2222-4222-8222-222222222222'

  it('filters by cwd', async () => {
    seedDb([
      { id: UUID_A, pid: 100, adapter: 'codex', ts: 1700000000000 - 12000 },
      { id: UUID_B, pid: 200, adapter: 'gemini', ts: 1700000000000 - 8000 },
    ])
    seedJsonl(UUID_A, '/repo/x')
    seedJsonl(UUID_B, '/repo/y')
    const out = await runStatusline({
      stdinJson: { workspace: { current_dir: '/repo/x' } },
      isAlive: () => true,
      now: () => 1700000000000,
    })
    expect(out).toContain('1 cnk')
    expect(out).toContain('codex')
    expect(out).not.toContain('gemini')
  })

  it('falls back to top-level cwd when workspace missing', async () => {
    seedDb([{ id: UUID_A, pid: 100, adapter: 'codex', ts: 1700000000000 - 5000 }])
    seedJsonl(UUID_A, '/repo/x')
    const out = await runStatusline({
      stdinJson: { cwd: '/repo/x' },
      isAlive: () => true,
      now: () => 1700000000000,
    })
    expect(out).toContain('codex 5s')
  })

  it('filters dead pids', async () => {
    seedDb([{ id: UUID_A, pid: 100, adapter: 'codex', ts: 1700000000000 - 5000 }])
    seedJsonl(UUID_A, '/repo/x')
    const out = await runStatusline({
      stdinJson: { workspace: { current_dir: '/repo/x' } },
      isAlive: () => false,
      now: () => 1700000000000,
    })
    expect(out).toBe('')
  })

  it('returns empty (not crash) on malformed stdin', async () => {
    const out = await runStatusline({
      stdinJson: 'garbage',
      isAlive: () => true,
      now: () => 1700000000000,
    })
    expect(out).toBe('')
  })
})
