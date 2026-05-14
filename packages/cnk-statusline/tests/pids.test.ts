import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listLiveSubagents } from '../src/pids.js'

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'
const UUID_C = '33333333-3333-4333-8333-333333333333'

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

/** Write JSONL records to pids.jsonl */
function seedJsonl(
  rows: Array<{ id: string; pid: number; adapter: string; ts: string }>,
): void {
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

describe('listLiveSubagents', () => {
  it('returns [] when no pids.jsonl and no snapshot', () => {
    expect(listLiveSubagents(() => true)).toEqual([])
  })

  it('reads rows and applies liveness predicate', () => {
    seedJsonl([
      { id: UUID_A, pid: 100, adapter: 'claude-code', ts: '2024-01-01T00:00:01.000Z' },
      { id: UUID_B, pid: 200, adapter: 'codex', ts: '2024-01-01T00:00:02.000Z' },
      { id: UUID_C, pid: 300, adapter: 'gemini', ts: '2024-01-01T00:00:03.000Z' },
    ])
    const live = listLiveSubagents((pid) => pid !== 200)
    expect(live.map((r) => r.subagentId).sort()).toEqual([UUID_A, UUID_C])
  })

  it('filters rows with malformed (non-UUID) subagent_id', () => {
    seedJsonl([
      { id: UUID_A, pid: 100, adapter: 'codex', ts: '2024-01-01T00:00:01.000Z' },
      { id: '../../etc/passwd', pid: 200, adapter: 'codex', ts: '2024-01-01T00:00:02.000Z' },
      { id: 'abc', pid: 300, adapter: 'codex', ts: '2024-01-01T00:00:03.000Z' },
    ])
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_A])
  })

  it('returns rows in started_at ASC order', () => {
    // Seed out of chronological order — C, A, B — reader must sort by started_at
    seedJsonl([
      { id: UUID_C, pid: 300, adapter: 'gemini', ts: '2024-01-01T00:00:03.000Z' },
      { id: UUID_A, pid: 100, adapter: 'claude-code', ts: '2024-01-01T00:00:01.000Z' },
      { id: UUID_B, pid: 200, adapter: 'codex', ts: '2024-01-01T00:00:02.000Z' },
    ])
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_A, UUID_B, UUID_C])
  })

  it('returns [] on malformed pids.jsonl line (tolerates partial)', () => {
    writeFileSync(join(tmp, 'pids.jsonl'), 'not json\n')
    expect(listLiveSubagents(() => true)).toEqual([])
  })

  it('maps started_at ISO string to numeric startedAt', () => {
    const ts = '2024-06-15T12:00:00.000Z'
    seedJsonl([{ id: UUID_A, pid: 100, adapter: 'claude-code', ts }])
    const [row] = listLiveSubagents(() => true)
    expect(row.startedAt).toBe(Date.parse(ts))
    expect(typeof row.startedAt).toBe('number')
  })

  it('applies remove op from jsonl', () => {
    // Record UUID_A and UUID_B, then remove UUID_A
    const lines = [
      JSON.stringify({
        v: 1, op: 'record', ts: '2024-01-01T00:00:01.000Z',
        subagent_id: UUID_A, pid: 100, adapter: 'claude-code',
        started_at: '2024-01-01T00:00:01.000Z',
      }),
      JSON.stringify({
        v: 1, op: 'record', ts: '2024-01-01T00:00:02.000Z',
        subagent_id: UUID_B, pid: 200, adapter: 'codex',
        started_at: '2024-01-01T00:00:02.000Z',
      }),
      JSON.stringify({
        v: 1, op: 'remove', ts: '2024-01-01T00:00:03.000Z',
        subagent_id: UUID_A,
      }),
    ].join('\n')
    writeFileSync(join(tmp, 'pids.jsonl'), lines + '\n')
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_B])
  })

  it('snapshot + jsonl tail replay', () => {
    // Snapshot has UUID_A; jsonl tail adds UUID_B and removes UUID_A
    const snap = {
      projection: [
        { subagent_id: UUID_A, pid: 100, adapter: 'claude-code', started_at: '2024-01-01T00:00:01.000Z' },
      ],
    }
    writeFileSync(join(tmp, 'pids.snap.json'), JSON.stringify(snap))
    const lines = [
      JSON.stringify({
        v: 1, op: 'record', ts: '2024-01-01T00:00:02.000Z',
        subagent_id: UUID_B, pid: 200, adapter: 'codex',
        started_at: '2024-01-01T00:00:02.000Z',
      }),
      JSON.stringify({
        v: 1, op: 'remove', ts: '2024-01-01T00:00:03.000Z',
        subagent_id: UUID_A,
      }),
    ].join('\n')
    writeFileSync(join(tmp, 'pids.jsonl'), lines + '\n')
    const live = listLiveSubagents(() => true)
    expect(live.map((r) => r.subagentId)).toEqual([UUID_B])
  })
})
