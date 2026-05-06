import { EnrichedModel, ParamScorer, PriorityRule } from './types';

export const BLOCKLIST_THRESHOLD = -1000;

export function matchRule(m: EnrichedModel, r: PriorityRule): number {
  let matches = 0;
  if (r.match.agent && r.match.agent !== m.agent) return 0;
  if (r.match.org && r.match.org !== m.bench?.meta?.organization) return 0;
  if (r.match.modelIdGlob && !new RegExp(r.match.modelIdGlob.replace('*', '.*')).test(m.id)) return 0;
  if (r.match.maxInputPricePerM !== undefined && (m.bench?.meta?.input_price_per_m ?? Infinity) > r.match.maxInputPricePerM) return 0;
  if (r.match.maxOutputPricePerM !== undefined && (m.bench?.meta?.output_price_per_m ?? Infinity) > r.match.maxOutputPricePerM) return 0;
  if (r.match.open_weight !== undefined && m.bench?.meta?.open_weight !== r.match.open_weight) return 0;
  if (r.match.minContextWindow !== undefined && (m.bench?.meta?.context_window ?? 0) < r.match.minContextWindow) return 0;
  if (r.match.modality && !m.bench?.meta?.modalities?.includes(r.match.modality)) return 0;
  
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
