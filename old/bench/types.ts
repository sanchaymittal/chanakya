// src/bench/types.ts
export type CategoryScores = Record<string, number>

export interface BenchRecordMeta {
  input_price_per_m?: number
  output_price_per_m?: number
  open_weight?: boolean
  context_window?: number | null
  modalities?: string[]
  organization?: string
}

export interface BenchRecord {
  alias: string
  scores: Record<string, number>         // benchmark_id → normalized score in [0,1]
  categoryScores: CategoryScores          // category → mean of that category's benchmark scores
  fetchedAt: string                       // ISO timestamp
  meta: BenchRecordMeta
}

export interface BenchProviderConfig {
  name: string
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

export interface BenchProvider {
  name: string
  fetchBenches(aliases: string[]): Promise<BenchRecord[]>
  listCategories(): Promise<string[]>
}
