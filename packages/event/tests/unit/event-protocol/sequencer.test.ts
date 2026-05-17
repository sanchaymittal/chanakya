import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'
import { SeqStore } from '../../../../daemon/src/storage/seq-store-jsonl.js'

describe('SeqStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let s: SeqStore
  beforeEach(async () => { fix = await makeCnkHome(); s = new SeqStore(); await s.boot() })
  afterEach(async () => { await s.close(); await fix.cleanup() })

  test('subject-seq starts at 1', async () => { expect(await s.nextSubjectSeq('foo')).toBe(1) })
  test('subject-seq monotonic increment', async () => {
    expect(await s.nextSubjectSeq('foo')).toBe(1)
    expect(await s.nextSubjectSeq('foo')).toBe(2)
    expect(await s.nextSubjectSeq('foo')).toBe(3)
  })
  test('per-subject independence', async () => {
    await s.nextSubjectSeq('a'); await s.nextSubjectSeq('a')
    expect(await s.nextSubjectSeq('b')).toBe(1)
  })
  test('sub-seq UPSERT semantics', async () => {
    await s.setSubSeq('sub1', 'subj.x', 5)
    await s.setSubSeq('sub1', 'subj.x', 10)
    expect(s.getSubSeq('sub1', 'subj.x')).toBe(10)
  })
  test('boot replay restores subject-seq', async () => {
    await s.nextSubjectSeq('alpha'); await s.nextSubjectSeq('alpha'); await s.nextSubjectSeq('alpha')
    await s.close()
    const fresh = new SeqStore(); await fresh.boot()
    expect(await fresh.nextSubjectSeq('alpha')).toBe(4)
    await fresh.close()
  })
})
