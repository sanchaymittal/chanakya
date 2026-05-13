import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('listHistorySubagents', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined
  let jsonlDir: string

  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-hist-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    jsonlDir = join(tmpHome, 'subagents')
    mkdirSync(jsonlDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  function seed(id: string, events: object[], mtimeSec: number): void {
    const lines = events.map((e, i) => JSON.stringify({ ts: new Date((mtimeSec - 100 + i) * 1000).toISOString(), event: e })).join('\n')
    const path = join(jsonlDir, `${id}.jsonl`)
    writeFileSync(path, lines + '\n')
    utimesSync(path, mtimeSec, mtimeSec)
  }

  // Use valid UUID v4 sentinels for isValidSubagentId (UUID regex in paths.ts)
  const idA = '00000000-0000-4000-8000-000000000001'
  const idB = '00000000-0000-4000-8000-000000000002'
  const idC = '00000000-0000-4000-8000-000000000003'

  it('returns empty when subagents dir is empty', async () => {
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()).toEqual([])
  })

  it('returns finished subagents, sorted by mtime DESC', async () => {
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done', summary: 'ok' }], 1_000_000)
    seed(idB, [{ type: 'subagent_started', agent: 'codex', cwd: '/y' }, { type: 'done', summary: 'ok' }], 2_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows.map((r) => r.subagentId)).toEqual([idB, idA])
    expect(rows[0].adapter).toBe('codex')
    expect(rows[0].phase).toBe('done')
    expect(rows[1].adapter).toBe('claude-code')
  })

  it('detects cancelled phase from error+message=cancelled', async () => {
    seed(idA, [
      { type: 'subagent_started', agent: 'opencode', cwd: '/z' },
      { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false },
    ], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('cancelled')
  })

  it('detects error phase when message is not "cancelled"', async () => {
    seed(idA, [
      { type: 'subagent_started', agent: 'gemini', cwd: '/z' },
      { type: 'error', kind: 'unknown', message: 'spawn failed' },
    ], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('error')
  })

  it('returns unknown phase when no terminal event', async () => {
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'thought', text: 'hmm' }], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('unknown')
  })

  it('caps to limit (default 20)', async () => {
    for (let i = 0; i < 25; i++) {
      const seq = String(i + 1).padStart(12, '0')
      const id = `00000000-0000-4000-8000-${seq}`
      seed(id, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done' }], 1_000_000 + i)
    }
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents().length).toBe(20)
    expect(listHistorySubagents(5).length).toBe(5)
  })

  it('skips invalid subagent ids', async () => {
    seed('not-a-valid-uuid', [{ type: 'done' }], 1_000_000)
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done' }], 2_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows.length).toBe(1)
    expect(rows[0].subagentId).toBe(idA)
  })
})
