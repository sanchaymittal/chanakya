import { describe, it, expect } from 'vitest';
import { SCORERS } from '../../../src/agents/scorers/registry';

describe('scorers registry', () => {
  it('has 7 scorers in correct order', () => {
    expect(SCORERS.length).toBe(7);
    expect(SCORERS[0].name).toBe('availability');
    expect(SCORERS[1].name).toBe('quota');
    expect(SCORERS[2].name).toBe('constraints');
    expect(SCORERS[3].name).toBe('effort');
    expect(SCORERS[4].name).toBe('benchScorer');
    expect(SCORERS[5].name).toBe('priority');
    expect(SCORERS[6].name).toBe('cost');
  });
});
