// packages/cnk/tests/soak/100k-crash-soak.test.ts
// Merge-gate soak: 100k seq updates × 5 forced restarts — shadow map must match projection.
// "Crash" here = graceful close (AppendLog.close flushes dirty), then reboot.
// This verifies that the append+flush+replay cycle is correct across many restarts,
// not POSIX crash safety (ungraceful kill — that requires a separate multi-process test).
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../helpers/jsonl-fixture'
import { SeqStore } from '../../src/event-protocol/seq-store-jsonl'

describe('soak — 100k seq updates × 5 graceful restarts (merge-gate)', { timeout: 60_000 }, () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('shadow map matches projection after 5 forced restarts during 100k updates', async () => {
    const shadow = new Map<string, number>()
    let s = new SeqStore(); await s.boot()
    const crashPoints = new Set([20_000, 40_000, 60_000, 80_000, 95_000])
    for (let i = 0; i < 100_000; i++) {
      const subj = `s${i % 200}`
      const next = await s.nextSubjectSeq(subj)
      shadow.set(subj, next)
      if (crashPoints.has(i)) {
        await s.close()
        s = new SeqStore(); await s.boot()
      }
    }
    await s.close()
    const fresh = new SeqStore(); await fresh.boot()
    for (const [subj, expected] of shadow) {
      const got = await fresh.nextSubjectSeq(subj)
      // After reboot, nextSubjectSeq advances by 1 from stored value.
      // shadow holds the last value WE saw; a reboot then nextSubjectSeq gives expected+1.
      expect(got).toBe(expected + 1)
    }
    await fresh.close()
  })
})
