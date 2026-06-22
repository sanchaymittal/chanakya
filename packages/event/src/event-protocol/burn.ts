import type { ModelEffort } from '@sanchaymittal/cnk-adapters'
import type { BurnRouteType, BurnTerminalKind } from '@sanchaymittal/cnk-adapters'

export interface BurnTokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreate5m: number
  cacheCreate1h: number
}

export interface BurnCostEstimate {
  input: number
  output: number
  cacheCreate5m: number
  cacheCreate1h: number
  cacheRead: number
  total: number
}

export interface BurnSummary {
  adapter: string
  model: string
  effort: ModelEffort | null
  routeType: BurnRouteType
  terminalKind: BurnTerminalKind | null
  wallMs: number
  inputTokens: number
  outputTokens: number
  cacheTokens: {
    readTokens: number
    create5m: number
    create1h: number
    total: number
  }
  /**
   * Honest real spend. 0 is correct for genuinely free tiers (e.g. gemini
   * free-oauth). For a paid adapter whose SDK doesn't expose price, this is
   * imputed from costNormalized and `costActualEstimated` is set true.
   */
  costActual: BurnCostEstimate
  /** True when costActual was imputed (tokens × reference price) rather than reported by the adapter's own SDK/API. */
  costActualEstimated: boolean
  /**
   * tokens × public-API reference price, always computed regardless of
   * pricing tier — used for cross-adapter quality-per-$ comparison.
   */
  costNormalized: BurnCostEstimate
}

interface PricingRow {
  input: number
  output: number
  cacheCreate5m: number
  cacheCreate1h: number
  cacheRead: number
}

const PRICING: Record<string, PricingRow> = {
  'claude-sonnet-4-6': { input: 3, output: 15, cacheCreate5m: 3.75, cacheCreate1h: 6, cacheRead: 0.3 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheCreate5m: 1.25, cacheCreate1h: 2, cacheRead: 0.1 },
  'claude-opus-4-6': { input: 15, output: 75, cacheCreate5m: 18.75, cacheCreate1h: 30, cacheRead: 1.5 },
  // Public reference rates (no cache-write/read tiers published; reuse input
  // rate for cache-create and a nominal discount for cache-read so
  // costNormalized stays comparable across adapters rather than zeroing out).
  'gpt-5.5': { input: 1.75, output: 14, cacheCreate5m: 1.75, cacheCreate1h: 1.75, cacheRead: 0.175 },
  'gpt-5': { input: 1.25, output: 10, cacheCreate5m: 1.25, cacheCreate1h: 1.25, cacheRead: 0.125 },
  'gpt-4o': { input: 2.5, output: 10, cacheCreate5m: 2.5, cacheCreate1h: 2.5, cacheRead: 1.25 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5, cacheCreate5m: 0.3, cacheCreate1h: 0.3, cacheRead: 0.075 },
  'gemini-2.5-pro': { input: 1.25, output: 10, cacheCreate5m: 1.25, cacheCreate1h: 1.25, cacheRead: 0.31 },
}

/**
 * Adapter serviceTier values that are genuinely free (no real spend to
 * impute). Used to decide whether a reported costUsd of 0 means "free tier"
 * (costActual stays 0, not flagged) vs "paid but unreported" (costActual
 * falls back to costNormalized, flagged costActualEstimated).
 */
export const FREE_TIER_SERVICE_TIERS: readonly string[] = ['free-oauth']

function zeroCost(): BurnCostEstimate {
  return { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0, total: 0 }
}

function pickPricing(model: string): PricingRow | null {
  if (PRICING[model]) return PRICING[model]!
  for (const key of Object.keys(PRICING)) {
    if (model.startsWith(key)) return PRICING[key]!
  }
  return null
}

export function estimateBurnCost(model: string, tokenUsage: BurnTokenUsage): BurnCostEstimate {
  const rates = pickPricing(model)
  if (rates === null) return zeroCost()
  const cost = {
    input: (tokenUsage.inputTokens / 1_000_000) * rates.input,
    output: (tokenUsage.outputTokens / 1_000_000) * rates.output,
    cacheCreate5m: (tokenUsage.cacheCreate5m / 1_000_000) * rates.cacheCreate5m,
    cacheCreate1h: (tokenUsage.cacheCreate1h / 1_000_000) * rates.cacheCreate1h,
    cacheRead: (tokenUsage.cacheReadTokens / 1_000_000) * rates.cacheRead,
    total: 0,
  }
  cost.total = cost.input + cost.output + cost.cacheCreate5m + cost.cacheCreate1h + cost.cacheRead
  return cost
}

export interface BuildBurnSummaryArgs {
  adapter: string
  model: string
  wallMs: number
  tokenUsage: BurnTokenUsage
  effort?: ModelEffort | null
  routeType?: BurnRouteType
  terminalKind?: BurnTerminalKind | null
  /** Real spend reported by the adapter's own SDK/API, when available. Omit when the adapter has no real-cost signal at all (costActual falls back to the normalized estimate, flagged). */
  costActual?: BurnCostEstimate
  /** Set true when the adapter is on a genuinely free/no-cost tier (e.g. gemini free-oauth) so costActual of 0 is NOT treated as an estimate. */
  costActualIsFree?: boolean
}

export function buildBurnSummary(a: BuildBurnSummaryArgs): BurnSummary {
  const costNormalized = estimateBurnCost(a.model, a.tokenUsage)
  const costActual = a.costActual ?? (a.costActualIsFree ? zeroCost() : costNormalized)
  const costActualEstimated = a.costActual === undefined && !a.costActualIsFree
  return {
    adapter: a.adapter,
    model: a.model,
    effort: a.effort ?? null,
    routeType: a.routeType ?? 'relay',
    terminalKind: a.terminalKind ?? null,
    wallMs: a.wallMs,
    inputTokens: a.tokenUsage.inputTokens,
    outputTokens: a.tokenUsage.outputTokens,
    cacheTokens: {
      readTokens: a.tokenUsage.cacheReadTokens,
      create5m: a.tokenUsage.cacheCreate5m,
      create1h: a.tokenUsage.cacheCreate1h,
      total: a.tokenUsage.cacheReadTokens + a.tokenUsage.cacheCreate5m + a.tokenUsage.cacheCreate1h,
    },
    costActual,
    costActualEstimated,
    costNormalized,
  }
}
