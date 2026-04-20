import type { EnrichedModel, SelectionCtx } from './types';
import { availabilityScorer } from './availability';
import { effortScorer } from './effort';
import { benchScorer } from './bench';
import { priorityScorer } from './priority';

export interface ParamScorer {
  name: string;
  weight: number;
  score: (m: EnrichedModel, ctx: SelectionCtx) => number | null;
}

export const SCORERS: ParamScorer[] = [
  availabilityScorer,
  effortScorer,
  benchScorer,
  priorityScorer,
];
