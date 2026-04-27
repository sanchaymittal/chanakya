import { describe, it, expect } from 'vitest';
import { effortScorer } from '../../../src/agents/scorers/effort';

describe('effortScorer', () => {
  it('returns 1 for exact match', () => {
    const model = { effort: 'medium' };
    const context = { effort: 'medium' };
    expect(effortScorer.score(model as any, context as any)).toBe(1);
  });

  it('returns 0.75 for 1 tier diff', () => {
    const model = { effort: 'low' };
    const context = { effort: 'medium' };
    expect(effortScorer.score(model as any, context as any)).toBe(0.75);
  });

  it('returns 0 for max diff', () => {
    const model = { effort: 'low' };
    const context = { effort: 'max' };
    expect(effortScorer.score(model as any, context as any)).toBe(0);
  });

  it('returns null if effort missing in context', () => {
    const model = { effort: 'low' };
    const context = {};
    expect(effortScorer.score(model as any, context as any)).toBe(null);
  });
});
