import { HARD_FILTER_WEIGHT, type ParamScorer } from './types'
export const quotaScorer: ParamScorer = {
  name: 'quota',
  weight: HARD_FILTER_WEIGHT,
  score: (m) => (m.quotaOk ? 1 : 0),
}
export async function getCachedOrProbeQuota(_agentName: string): Promise<boolean> {
  return true
}
