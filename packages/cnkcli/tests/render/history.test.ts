import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _clearIntentCache } from '../../src/render/intent.js'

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

  describe('fixes + intent', () => {
    beforeEach(() => {
      vi.resetModules()
      vi.doUnmock('../../src/render/pids.js')
      _clearIntentCache()
    })

    it('filters out currently-running subagents via listLiveSubagents cross-ref', async () => {
      const idActive = '00000000-0000-4000-8000-000000000001'
      const idFinished = '00000000-0000-4000-8000-000000000002'

      seed(idActive, [
        { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },
        { type: 'thought', text: 'still thinking' },
      ], 1_000_000)
      seed(idFinished, [
        { type: 'subagent_started', agent: 'codex', cwd: '/y' },
        { type: 'done' },
      ], 2_000_000)

      vi.doMock('../../src/render/pids.js', () => ({
        listLiveSubagents: () => [{ subagentId: idActive, pid: 9999, adapter: 'claude-code', startedAt: 0 }],
        defaultIsAlive: () => true,
      }))
      const { listHistorySubagents } = await import('../../src/render/history.js')
      const rows = listHistorySubagents()
      expect(rows.map((r) => r.subagentId)).toEqual([idFinished])
    })

    it('wallSec from firstEventTs (not file mtime)', async () => {
      const idWall = '00000000-0000-4000-8000-000000000003'
      const startTs = '2026-05-13T10:00:00.000Z'
      const endTs = '2026-05-13T10:00:42.000Z'
      const path = join(jsonlDir, `${idWall}.jsonl`)
      writeFileSync(
        path,
        JSON.stringify({ ts: startTs, event: { type: 'subagent_started', agent: 'claude-code', cwd: '/x' } }) + '\n' +
        JSON.stringify({ ts: endTs, event: { type: 'done' } }) + '\n',
      )
      utimesSync(path, 2_000_000, 2_000_000)
      const { listHistorySubagents } = await import('../../src/render/history.js')
      const rows = listHistorySubagents()
      const row = rows.find((r) => r.subagentId === idWall)
      expect(row).toBeDefined()
      expect(row!.wallSec).toBe(42)
    })

    it('attaches intent from subagent_started event', async () => {
      const idIntent = '00000000-0000-4000-8000-000000000004'
      seed(idIntent, [
        { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review pr 422' },
        { type: 'done' },
      ], 1_000_000)
      const { listHistorySubagents } = await import('../../src/render/history.js')
      const rows = listHistorySubagents()
      const row = rows.find((r) => r.subagentId === idIntent)
      expect(row).toBeDefined()
      expect(row!.intent).toBe('review pr 422')
    })

    it('intent undefined when subagent_started has no intent', async () => {
      const idNoIntent = '00000000-0000-4000-8000-000000000005'
      seed(idNoIntent, [
        { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },
        { type: 'done' },
      ], 1_000_000)
      const { listHistorySubagents } = await import('../../src/render/history.js')
      const rows = listHistorySubagents()
      const row = rows.find((r) => r.subagentId === idNoIntent)
      expect(row).toBeDefined()
      expect(row!.intent).toBeUndefined()
    })
  })
})
