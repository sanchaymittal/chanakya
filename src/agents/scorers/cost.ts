import type { ParamScorer } from './types'

/**
 * Soft preference scorer: ranks cheaper models higher within the candidate set.
 *
 * - Returns null when bench metadata lacks pricing for the model (so the scorer is
 *   ignored entirely for this candidate, rather than penalising it).
 * - Score is `1 - blendedPrice/maxBlendedPrice`, where blendedPrice is the mean of
 *   `input_price_per_m` and `output_price_per_m` (only the side(s) that exist).
 * - The denominator (max blended price across the candidate set) is computed
 *   inline by `selectModel()` in `src/agents/select.ts` and stashed on
 *   `ctx.costMax`; absent that, the scorer falls back to a `1 / (1 + price)`
 *   curve so it still produces a sensible monotonic ordering on its own.
 *
 * This is distinct from the `priority` scorer's hard-filter price ceilings — that
 * one *excludes* candidates over a budget; this one *prefers* the cheaper among
 * the survivors.
 */
function blendedPrice(meta: { input_price_per_m?: number; output_price_per_m?: number } | undefined): number | null {
  if (!meta) return null
  const parts: number[] = []
  if (typeof meta.input_price_per_m === 'number') parts.push(meta.input_price_per_m)
  if (typeof meta.output_price_per_m === 'number') parts.push(meta.output_price_per_m)
  if (parts.length === 0) return null
  return parts.reduce((a, b) => a + b, 0) / parts.length
}

export const costScorer: ParamScorer = {
  name: 'cost',
  weight: 1.0,
  score(m, ctx) {
    const price = blendedPrice(m.bench?.meta)
    if (price === null) return null
    const max = ctx.costMax
    if (max && max > 0) {
      const clipped = Math.min(price, max)
      return 1 - clipped / max
    }
    return 1 / (1 + price)
  },
}
