import { describe, it, expect } from 'vitest'
import { availabilityScorer } from '../../../src/agents/scorers/availability'
import { quotaScorer } from '../../../src/agents/scorers/quota'
import { HARD_FILTER_WEIGHT } from '../../../src/agents/scorers/types'

const model: any = { agent: 'x', id: 'y', available: true, quotaOk: true }

describe('hard filters', () => {
  it('availabilityScorer returns 1 when available, 0 otherwise; weight=HARD', () => {
    expect(availabilityScorer.weight).toBe(HARD_FILTER_WEIGHT)
    expect(availabilityScorer.score({ ...model, available: true }, {} as any)).toBe(1)
    expect(availabilityScorer.score({ ...model, available: false }, {} as any)).toBe(0)
  })
  it('quotaScorer returns 1 when quotaOk, 0 otherwise; weight=HARD', () => {
    expect(quotaScorer.weight).toBe(HARD_FILTER_WEIGHT)
    expect(quotaScorer.score({ ...model, quotaOk: true }, {} as any)).toBe(1)
    expect(quotaScorer.score({ ...model, quotaOk: false }, {} as any)).toBe(0)
  })
})
