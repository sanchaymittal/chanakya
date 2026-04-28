import { describe, it, expect } from 'vitest'
import { constraintsScorer } from '../../../src/agents/scorers/constraints'
import { HARD_FILTER_WEIGHT } from '../../../src/agents/scorers/types'

const baseCtx = {
  intentBenchCategories: [],
  priorityRules: [],
}

function model(meta: {
  input_price_per_m?: number
  output_price_per_m?: number
  context_window?: number
} | null) {
  return {
    agent: 'a',
    id: 'm',
    effort: 'medium',
    intents: ['coding'],
    available: true,
    quotaOk: true,
    bench: meta === null ? null : { meta },
  } as any
}

describe('constraintsScorer', () => {
  it('has HARD_FILTER_WEIGHT', () => {
    expect(constraintsScorer.weight).toBe(HARD_FILTER_WEIGHT)
  })

  it('passes (score=1) when no constraints set', () => {
    const ctx = { ...baseCtx } as any
    expect(constraintsScorer.score(model({ input_price_per_m: 999 }), ctx)).toBe(1)
  })

  it('passes (score=1) when constraints is undefined', () => {
    const ctx = { ...baseCtx, constraints: undefined } as any
    expect(constraintsScorer.score(model({ input_price_per_m: 999 }), ctx)).toBe(1)
  })

  describe('maxInputPricePerM', () => {
    it('rejects model when input price exceeds ceiling', () => {
      const ctx = { ...baseCtx, constraints: { maxInputPricePerM: 1 } } as any
      expect(constraintsScorer.score(model({ input_price_per_m: 5 }), ctx)).toBe(0)
    })

    it('passes model when input price equals ceiling', () => {
      const ctx = { ...baseCtx, constraints: { maxInputPricePerM: 5 } } as any
      expect(constraintsScorer.score(model({ input_price_per_m: 5 }), ctx)).toBe(1)
    })

    it('passes model when input price is below ceiling', () => {
      const ctx = { ...baseCtx, constraints: { maxInputPricePerM: 10 } } as any
      expect(constraintsScorer.score(model({ input_price_per_m: 0.5 }), ctx)).toBe(1)
    })

    it('rejects model without pricing metadata (treated as Infinity)', () => {
      const ctx = { ...baseCtx, constraints: { maxInputPricePerM: 1 } } as any
      expect(constraintsScorer.score(model({}), ctx)).toBe(0)
    })

    it('rejects model with null bench (treated as Infinity)', () => {
      const ctx = { ...baseCtx, constraints: { maxInputPricePerM: 1 } } as any
      expect(constraintsScorer.score(model(null), ctx)).toBe(0)
    })
  })

  describe('maxOutputPricePerM', () => {
    it('rejects model when output price exceeds ceiling', () => {
      const ctx = { ...baseCtx, constraints: { maxOutputPricePerM: 2 } } as any
      expect(constraintsScorer.score(model({ output_price_per_m: 10 }), ctx)).toBe(0)
    })

    it('passes model when output price is within ceiling', () => {
      const ctx = { ...baseCtx, constraints: { maxOutputPricePerM: 10 } } as any
      expect(constraintsScorer.score(model({ output_price_per_m: 5 }), ctx)).toBe(1)
    })

    it('rejects model without output price metadata (treated as Infinity)', () => {
      const ctx = { ...baseCtx, constraints: { maxOutputPricePerM: 2 } } as any
      expect(constraintsScorer.score(model({}), ctx)).toBe(0)
    })
  })

  describe('minContextWindow', () => {
    it('rejects model when context window is below minimum', () => {
      const ctx = { ...baseCtx, constraints: { minContextWindow: 100000 } } as any
      expect(constraintsScorer.score(model({ context_window: 32000 }), ctx)).toBe(0)
    })

    it('passes model when context window equals minimum', () => {
      const ctx = { ...baseCtx, constraints: { minContextWindow: 100000 } } as any
      expect(constraintsScorer.score(model({ context_window: 100000 }), ctx)).toBe(1)
    })

    it('passes model when context window exceeds minimum', () => {
      const ctx = { ...baseCtx, constraints: { minContextWindow: 100000 } } as any
      expect(constraintsScorer.score(model({ context_window: 200000 }), ctx)).toBe(1)
    })

    it('rejects model with no context_window metadata (treated as 0)', () => {
      const ctx = { ...baseCtx, constraints: { minContextWindow: 1 } } as any
      expect(constraintsScorer.score(model({}), ctx)).toBe(0)
    })
  })

  describe('multiple constraints', () => {
    it('rejects when any one constraint fails', () => {
      const ctx = {
        ...baseCtx,
        constraints: { maxInputPricePerM: 10, minContextWindow: 100000 },
      } as any
      // input price ok, but context window too small
      expect(constraintsScorer.score(model({ input_price_per_m: 5, context_window: 32000 }), ctx)).toBe(0)
    })

    it('passes when all constraints satisfied', () => {
      const ctx = {
        ...baseCtx,
        constraints: { maxInputPricePerM: 10, maxOutputPricePerM: 20, minContextWindow: 100000 },
      } as any
      expect(
        constraintsScorer.score(
          model({ input_price_per_m: 5, output_price_per_m: 15, context_window: 200000 }),
          ctx,
        ),
      ).toBe(1)
    })
  })
})
