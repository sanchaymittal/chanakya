import type { BillingMode } from './billing.js'

export const TASK_CLASSES = [
  'edit-localized',
  'multi-file-feature',
  'investigate-readonly',
  'review-findings',
  'terminal-ops',
] as const

export type TaskClass = typeof TASK_CLASSES[number]

export type TaskSpec = {
  id: string
  class: TaskClass
  effortHint?: string
  intentTemplate: string
  timeoutMs: number
  dir: string
}

export type BenchRow = {
  taskId: string
  class: TaskClass
  adapter: string
  model?: string
  effort: string
  solved: boolean
  ceiling: number
  burn: {
    wallMs: number
    inputTokens?: number
    outputTokens?: number
    costActualUsd: number
    costActualEstimated?: boolean
    costNormalizedUsd: number
  }
  billing: BillingMode
  issue: string | null
}

export type RouteEntry = {
  adapter: string
  effort: string
  solveRate: number
  medianWallMs: number
  ceiling: number
  billing: BillingMode
  n: number
}

export type RoutingTable = {
  generatedAt: string
  byClass: Record<TaskClass, RouteEntry[]>
}
