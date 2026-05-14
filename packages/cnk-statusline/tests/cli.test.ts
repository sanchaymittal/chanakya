import { describe, it, expect, beforeEach, afterEach } from 'vitest'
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

/** Write pid records to pids.jsonl */
function seedPids(rows: Array<{ id: string; pid: number; adapter: string; ts: string }>): void {
  const lines = rows
    .map((r) =>
      JSON.stringify({
        v: 1,
        op: 'record',
        ts: r.ts,
        subagent_id: r.id,
        pid: r.pid,
        adapter: r.adapter,
        started_at: r.ts,
      }),
    )
    .join('\n')
  writeFileSync(join(tmp, 'pids.jsonl'), lines + '\n')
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
  it('emits empty when no pids.jsonl', async () => {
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
    const nowMs = 1700000000000
    seedPids([
      { id: UUID_A, pid: 100, adapter: 'codex', ts: new Date(nowMs - 12000).toISOString() },
      { id: UUID_B, pid: 200, adapter: 'gemini', ts: new Date(nowMs - 8000).toISOString() },
    ])
    seedJsonl(UUID_A, '/repo/x')
    seedJsonl(UUID_B, '/repo/y')
    const out = await runStatusline({
      stdinJson: { workspace: { current_dir: '/repo/x' } },
      isAlive: () => true,
      now: () => nowMs,
    })
    expect(out).toContain('1 cnk')
    expect(out).toContain('codex')
    expect(out).not.toContain('gemini')
  })

  it('falls back to top-level cwd when workspace missing', async () => {
    const nowMs = 1700000000000
    seedPids([{ id: UUID_A, pid: 100, adapter: 'codex', ts: new Date(nowMs - 5000).toISOString() }])
    seedJsonl(UUID_A, '/repo/x')
    const out = await runStatusline({
      stdinJson: { cwd: '/repo/x' },
      isAlive: () => true,
      now: () => nowMs,
    })
    expect(out).toContain('codex 5s')
  })

  it('filters dead pids', async () => {
    const nowMs = 1700000000000
    seedPids([{ id: UUID_A, pid: 100, adapter: 'codex', ts: new Date(nowMs - 5000).toISOString() }])
    seedJsonl(UUID_A, '/repo/x')
    const out = await runStatusline({
      stdinJson: { workspace: { current_dir: '/repo/x' } },
      isAlive: () => false,
      now: () => nowMs,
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
