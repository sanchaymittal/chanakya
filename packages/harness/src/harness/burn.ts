import type { ModelEffort } from '@sanchaymittal/cnk-adapters'

export type BurnRouteType = 'relay' | 'native' | 'usage'
export type BurnTerminalKind = 'done' | 'error' | 'cancelled' | 'timeout' | 'usage'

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
  costEstimate: BurnCostEstimate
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
}

const DEFAULT_MODEL = 'claude-sonnet-4-6'

function pickPricing(model: string): PricingRow {
  if (PRICING[model]) return PRICING[model]!
  for (const key of Object.keys(PRICING)) {
    if (model.startsWith(key)) return PRICING[key]!
  }
  process.stderr.write(`warn: unknown model "${model}", falling back to ${DEFAULT_MODEL} rates\n`)
  return PRICING[DEFAULT_MODEL]!
}

export function estimateBurnCost(model: string, tokenUsage: BurnTokenUsage): BurnCostEstimate {
  const rates = pickPricing(model)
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
  costEstimate?: BurnCostEstimate
}

export function buildBurnSummary(a: BuildBurnSummaryArgs): BurnSummary {
  const costEstimate = a.costEstimate ?? estimateBurnCost(a.model, a.tokenUsage)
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
    costEstimate,
  }
}
