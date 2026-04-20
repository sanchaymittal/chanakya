import type { EnrichedModel, SelectionCtx } from './types';

export interface ParamScorer {
  name: string;
  weight: number;
  score: (m: EnrichedModel, ctx: SelectionCtx) => number | null;
}

export const SCORERS: ParamScorer[] = [
  // Registry in evaluation order
  // Assuming availability, quota, effort, bench, priority exist as individual files
  // (Placeholder for actual imports from files not yet created)
];
