import { describe, it, expect } from 'vitest'
import { costScorer } from '../../../src/agents/scorers/cost'

const baseCtx = {
  intentBenchCategories: [],
  priorityRules: [],
}

function model(opts: { input?: number; output?: number } | null) {
  return {
    agent: 'a',
    id: 'm',
    effort: 'medium',
    intents: ['coding'],
    available: true,
    quotaOk: true,
    bench: opts === null ? null : { meta: { input_price_per_m: opts.input, output_price_per_m: opts.output } },
  } as any
}

describe('costScorer', () => {
  it('returns null when bench metadata is missing', () => {
    expect(costScorer.score(model(null), baseCtx as any)).toBe(null)
  })

  it('returns null when no price fields are present', () => {
    expect(costScorer.score(model({}), baseCtx as any)).toBe(null)
  })

  it('without costMax: cheaper price -> higher score (monotonic)', () => {
    const cheap = costScorer.score(model({ input: 1, output: 5 }), baseCtx as any) as number
    const pricey = costScorer.score(model({ input: 50, output: 100 }), baseCtx as any) as number
    expect(cheap).toBeGreaterThan(pricey)
    expect(cheap).toBeGreaterThan(0)
    expect(pricey).toBeGreaterThan(0)
  })

  it('with costMax: cheapest -> 1, max-priced -> 0', () => {
    const ctx = { ...baseCtx, costMax: 100 } as any
    const cheap = costScorer.score(model({ input: 0, output: 0 }), ctx) as number
    const max = costScorer.score(model({ input: 100, output: 100 }), ctx) as number
    expect(cheap).toBeCloseTo(1, 6)
    expect(max).toBeCloseTo(0, 6)
  })

  it('with costMax: midpoint price -> 0.5', () => {
    const ctx = { ...baseCtx, costMax: 100 } as any
    const mid = costScorer.score(model({ input: 50, output: 50 }), ctx) as number
    expect(mid).toBeCloseTo(0.5, 6)
  })

  it('blends input + output equally when both present', () => {
    const ctx = { ...baseCtx, costMax: 100 } as any
    // blended = mean(20, 80) = 50 → score 1 - 50/100 = 0.5
    const blended = costScorer.score(model({ input: 20, output: 80 }), ctx) as number
    expect(blended).toBeCloseTo(0.5, 6)
  })

  it('uses only the side present when one price is missing', () => {
    const ctx = { ...baseCtx, costMax: 100 } as any
    const inputOnly = costScorer.score(model({ input: 30 }), ctx) as number
    expect(inputOnly).toBeCloseTo(0.7, 6)
  })

  it('clips prices above costMax to 0 (never negative)', () => {
    const ctx = { ...baseCtx, costMax: 50 } as any
    const overBudget = costScorer.score(model({ input: 200, output: 200 }), ctx) as number
    expect(overBudget).toBe(0)
  })
})
