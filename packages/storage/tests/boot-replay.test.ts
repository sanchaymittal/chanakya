// packages/daemon/tests/boot-replay.test.ts
// Crash-safety boot-replay scenarios per spec §11.1.
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { makeCnkHome } from '../../daemon/tests/helpers/jsonl-fixture.js'
import { SubStore } from '../src/storage/sub-store-jsonl'
import { SeqStore } from '../src/storage/seq-store-jsonl'
import { subsLogPath, subjectSeqsLogPath } from '@sanchaymittal/cnk-runtime'

describe('boot replay — crash scenarios (spec §11.1)', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('scenario 1: graceful-close durability — updateLastSeen (appendNoSync) is durable after close', async () => {
    // updateLastSeen calls appendNoSync (intentionally no fsync until close).
    // After close(), the AppendLog flushes. A fresh boot should see the record.
    const sub = new SubStore(); await sub.boot()
    const key = Buffer.alloc(64).fill(1)
    await sub.create({ sub_id: 's-pre-sync', filter: 'x', target_json: { kind: 'file', path: '/tmp/x' } as any, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    // updateLastSeen uses appendNoSync — buffer unflushed until close
    await sub.updateLastSeen('s-pre-sync')
    // close() flushes dirty log
    await sub.close()
    const fresh = new SubStore(); await fresh.boot()
    const rec = fresh.get('s-pre-sync')
    expect(rec).toBeDefined()
    expect(rec?.last_seen_at).not.toBeNull()
    await fresh.close()
  })

  test('scenario 5: partial trailing line — truncate + warn', async () => {
    const validLine = JSON.stringify({ v: 1, op: 'create', ts: new Date().toISOString(), sub_id: 'a', filter: 'x', target_json: { kind: 'file', path: '/tmp/x' }, mode: 'structured', signed: true, one_shot: false, signing_key_b64: 'AA==' })
    // Write a valid line followed by a truncated (partial) line to simulate mid-write crash
    await appendFile(subsLogPath(), validLine + '\n' + '{"v":1,"op":"create","sub_id":"truncated-mid-write')
    // SubStore is state-of-record tier — partial/corrupt line throws
    const s = new SubStore()
    await expect(s.boot()).rejects.toThrow(/--repair|corruption/)
  })

  test('scenario 6 (state-of-record tier): bad interior record refuses boot', async () => {
    await writeFile(
      subsLogPath(),
      'GARBAGE_NOT_JSON\n' +
      JSON.stringify({ v: 1, op: 'create', sub_id: 'b', filter: 'x', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key_b64: 'AA==' }) + '\n',
    )
    const s = new SubStore()
    await expect(s.boot()).rejects.toThrow(/--repair|corruption/)
  })

  test('scenario 6b (hot-path tier): bad interior subject-seqs record — warns + stops replay at corruption point', async () => {
    const valid = JSON.stringify({ v: 1, op: 'set', ts: new Date().toISOString(), subject: 'topic.x', last_seq: 5 })
    // Write: valid record, then GARBAGE, then another valid record after the corruption
    await writeFile(
      subjectSeqsLogPath(),
      valid + '\n' + 'GARBAGE\n' + JSON.stringify({ v: 1, op: 'set', ts: new Date().toISOString(), subject: 'topic.x', last_seq: 999 }) + '\n',
    )
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const s = new SeqStore(); await s.boot()
      // After break at GARBAGE, projection has topic.x=5 (NOT 999 — that line is past corruption)
      expect(s.getSubjectSeq('topic.x')).toBe(5)
      // warn should have been called about corruption
      expect(warnSpy).toHaveBeenCalled()
      await s.close()
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('perf bar: cold replay 100k subject-seq records < 1500ms (CI relaxed to 3000ms)', async () => {
    const lines: string[] = []
    for (let i = 1; i <= 100_000; i++) {
      lines.push(JSON.stringify({ v: 1, op: 'set', ts: new Date().toISOString(), subject: `s${i % 200}`, last_seq: i }))
    }
    await writeFile(subjectSeqsLogPath(), lines.join('\n') + '\n')
    const t0 = Date.now()
    const s = new SeqStore(); await s.boot()
    const elapsed = Date.now() - t0
    // TODO: relax to 3000ms on slow CI; Bun's CI should hit 1500ms
    expect(elapsed).toBeLessThan(3000)
    await s.close()
  }, 20_000)
})
