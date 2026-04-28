import { HARD_FILTER_WEIGHT, type EnrichedModel, type ParamScorer, type SelectionCtx } from './types'
import type { SelectionConstraints } from '../../types/task'

/**
 * Hard-filter scorer: enforces price ceilings and minimum context window.
 *
 * Returns 0 (fail) when the model violates any constraint in ctx.constraints:
 *   - maxInputPricePerM  — model input price exceeds ceiling
 *   - maxOutputPricePerM — model output price exceeds ceiling
 *   - minContextWindow   — model context window is below the minimum
 *
 * Returns 1 (pass) when no constraints are set, or the model satisfies all of them.
 *
 * Missing pricing metadata is treated conservatively: a model without price data
 * is assumed to violate any price ceiling (same convention as priorityScorer.matchRule).
 */
export const constraintsScorer: ParamScorer = {
  name: 'constraints',
  weight: HARD_FILTER_WEIGHT,
  score(m: EnrichedModel, ctx: SelectionCtx): number {
    const c = ctx.constraints as SelectionConstraints | undefined
    if (!c) return 1

    const meta: { input_price_per_m?: number; output_price_per_m?: number; context_window?: number } | undefined =
      m.bench?.meta

    if (c.maxInputPricePerM !== undefined) {
      const price = meta?.input_price_per_m ?? Infinity
      if (price > c.maxInputPricePerM) return 0
    }

    if (c.maxOutputPricePerM !== undefined) {
      const price = meta?.output_price_per_m ?? Infinity
      if (price > c.maxOutputPricePerM) return 0
    }

    if (c.minContextWindow !== undefined) {
      const ctx_window = meta?.context_window ?? 0
      if (ctx_window < c.minContextWindow) return 0
    }

    return 1
  },
}
