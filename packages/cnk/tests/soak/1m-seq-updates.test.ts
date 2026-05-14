// packages/cnk/tests/soak/1m-seq-updates.test.ts
// Nightly soak marker: 1M seq updates. Skipped in CI (merge-gate).
// Run via: bun --bun run vitest run tests/soak/1m-seq-updates.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../helpers/jsonl-fixture'
import { SeqStore } from '../../src/event-protocol/seq-store-jsonl'

describe('nightly soak — 1M seq updates (skipped in merge-gate CI)', { timeout: 600_000 }, () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test.skip('1M subject-seq updates stay monotone and replay correctly', async () => {
    const s = new SeqStore(); await s.boot()
    const finalSeqs = new Map<string, number>()
    for (let i = 0; i < 1_000_000; i++) {
      const subj = `s${i % 500}`
      const next = await s.nextSubjectSeq(subj)
      finalSeqs.set(subj, next)
    }
    await s.close()
    const fresh = new SeqStore(); await fresh.boot()
    for (const [subj, expected] of finalSeqs) {
      expect(fresh.getSubjectSeq(subj)).toBe(expected)
    }
    await fresh.close()
  })
})
