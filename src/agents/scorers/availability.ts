import { HARD_FILTER_WEIGHT, type ParamScorer } from './types'
export const availabilityScorer: ParamScorer = {
  name: 'availability',
  weight: HARD_FILTER_WEIGHT,
  score(m) { return m.available ? 1 : 0 },
}
