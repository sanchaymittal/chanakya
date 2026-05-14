import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'

describe('loadSubagents', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-subs-'))
    process.env.CNK_HOME = dir
    mkdirSync(path.join(dir, 'subagents'), { recursive: true })
    const nowMs = Date.now()
    // Write pids.jsonl with two subagents
    const pidsLines = [
      JSON.stringify({
        v: 1, op: 'record', ts: new Date(nowMs - 5000).toISOString(),
        subagent_id: UUID_A, pid: 99999, adapter: 'claude-code',
        started_at: new Date(nowMs - 5000).toISOString(),
      }),
      JSON.stringify({
        v: 1, op: 'record', ts: new Date(nowMs - 3000).toISOString(),
        subagent_id: UUID_B, pid: 99998, adapter: 'codex',
        started_at: new Date(nowMs - 3000).toISOString(),
      }),
    ].join('\n')
    writeFileSync(path.join(dir, 'pids.jsonl'), pidsLines + '\n')
    // Write per-subagent JSONL for phase inference
    writeFileSync(
      path.join(dir, 'subagents', `${UUID_A}.jsonl`),
      `{"id":1,"ts":"${new Date().toISOString()}","event":{"type":"subagent_started","agent":"claude-code","cwd":"${dir}"}}\n`,
    )
    writeFileSync(
      path.join(dir, 'subagents', `${UUID_B}.jsonl`),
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
