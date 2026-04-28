import type { ParamScorer } from './types';
import { availabilityScorer } from './availability';
import { quotaScorer } from './quota';
import { constraintsScorer } from './constraints';
import { effortScorer } from './effort';
import { benchScorer } from './bench';
import { priorityScorer } from './priority';
import { costScorer } from './cost';

export const SCORERS: ParamScorer[] = [
  availabilityScorer,
  quotaScorer,
  constraintsScorer,
  effortScorer,
  benchScorer,
  priorityScorer,
  costScorer,
];
