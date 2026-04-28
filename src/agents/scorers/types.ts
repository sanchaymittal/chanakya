export const HARD_FILTER_WEIGHT = Number.POSITIVE_INFINITY

export interface EnrichedModel {
  agent: string
  id: string
  effort: string // Using string temporarily as RegistryModelEntry is external
  intents: string[]
  benchAlias?: string
  available: boolean
  quotaOk: boolean
  bench: any // BenchRecord imported from "../../bench/types" - will resolve later
}

export interface SelectionCtx {
  intent?: string
  effort?: string
  constraints?: Record<string, unknown>
  intentBenchCategories: string[]
  priorityRules: PriorityRule[]
  /** Max blended ($/M tokens) across the candidate set; cost scorer uses this to normalise. */
  costMax?: number
}

export interface PriorityRule {
  name: string
  match: {
    agent?: string
    org?: string
    modelIdGlob?: string
    maxInputPricePerM?: number
    maxOutputPricePerM?: number
    open_weight?: boolean
    minContextWindow?: number
    modality?: string
  }
  boost: number
}

export interface ParamScorer {
  name: string
  weight: number
  score(model: EnrichedModel, ctx: SelectionCtx): number | null
}
