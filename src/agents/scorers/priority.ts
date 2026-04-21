import { EnrichedModel, ParamScorer, PriorityRule } from './types';

export const BLOCKLIST_THRESHOLD = -1000;

export function matchRule(m: EnrichedModel, r: PriorityRule): number {
  let matches = 0;
  if (r.agent && r.agent !== m.agent) return 0;
  if (r.org && r.org !== m.bench?.meta?.organization) return 0;
  if (r.modelIdGlob && !new RegExp(r.modelIdGlob.replace('*', '.*')).test(m.id)) return 0;
  if (r.maxInputPricePerM !== undefined && (m.bench?.meta?.input_price_per_m ?? Infinity) > r.maxInputPricePerM) return 0;
  if (r.maxOutputPricePerM !== undefined && (m.bench?.meta?.output_price_per_m ?? Infinity) > r.maxOutputPricePerM) return 0;
  if (r.open_weight !== undefined && m.bench?.meta?.open_weight !== r.open_weight) return 0;
  if (r.minContextWindow !== undefined && (m.bench?.meta?.context_window ?? 0) < r.minContextWindow) return 0;
  if (r.modality && !m.bench?.meta?.modalities?.includes(r.modality)) return 0;
  
  return r.boost ?? 0;
}

export const priorityScorer: ParamScorer = {
  name: 'priority',
  weight: 1.5,
  score(m: EnrichedModel, ctx: { priorityRules: PriorityRule[] }): number | null {
    let score = 0;
    for (const rule of ctx.priorityRules) {
      score += matchRule(m, rule);
    }
    return score;
  }
};
