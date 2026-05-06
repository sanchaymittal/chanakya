import { type ParamScorer } from './types';
import { EFFORT_ORDER } from '../registry';

export const effortScorer: ParamScorer = {
  name: 'effort',
  weight: 1,
  score(m, ctx) {
    if (!ctx.effort) return null;
    const modelIdx = EFFORT_ORDER.indexOf(m.effort as any);
    const targetIdx = EFFORT_ORDER.indexOf(ctx.effort as any);
    if (modelIdx === -1 || targetIdx === -1) return null;

    return 1 - Math.abs(modelIdx - targetIdx) / 4;
  }
};
