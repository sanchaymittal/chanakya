// tests/bench/types.test.ts
import { describe, it, expect } from 'vitest'
import type { BenchProvider, BenchRecord, CategoryScores } from '../../src/bench/types'

describe('bench types', () => {
  it('CategoryScores maps string → number in [0,1]', () => {
    const cs: CategoryScores = { coding: 0.73, reasoning: 0.61 }
    expect(cs.coding).toBeGreaterThanOrEqual(0)
    expect(cs.coding).toBeLessThanOrEqual(1)
  })
  it('BenchRecord carries alias + scores + categoryScores + fetchedAt', () => {
    const rec: BenchRecord = {
      alias: 'fake-model',
      scores: { 'bench-x': 0.5 },
      categoryScores: { coding: 0.5 },
      fetchedAt: new Date().toISOString(),
      meta: { input_price_per_m: 2_000_000, open_weight: false }
    }
    expect(rec.alias).toBe('fake-model')
  })
  it('BenchProvider has name, fetchBenches, listCategories', () => {
    const p: BenchProvider = {
      name: 'stub',
      async fetchBenches(_ids) { return [] },
      async listCategories() { return [] },
    }
    expect(p.name).toBe('stub')
  })
})
