import { describe, it, expect } from 'vitest';
import { matchRule, BLOCKLIST_THRESHOLD } from '../../../src/agents/scorers/priority';
import { EnrichedModel } from '../../../src/agents/scorers/types';

describe('PriorityScorer', () => {
  it('boosts matching rules', () => {
    const m: EnrichedModel = {
      agent: 'a1', id: 'm-cheap', available: true, quotaOk: true, bench: {
        alias: 'm-cheap', meta: { input_price_per_m: 100, open_weight: true, modalities: ['text'] },
        scores: {}, categoryScores: {}, fetchedAt: ''
      },
      effort: 'low', intents: ['coding']
    };
    const boost = matchRule(m, { name: 'test', match: { agent: 'a1' }, boost: 10 });
    expect(boost).toBe(10);
  });

  it('filters by multiple predicates', () => {
    const m: EnrichedModel = {
      agent: 'a1', id: 'm-cheap', available: true, quotaOk: true, bench: {
        alias: 'm-cheap', meta: { input_price_per_m: 100, open_weight: true },
        scores: {}, categoryScores: {}, fetchedAt: ''
      },
      effort: 'low', intents: ['coding']
    };
    const score = matchRule(m, { name: 'test', match: { agent: 'a1', open_weight: true }, boost: 5 });
    expect(score).toBe(5);
    const fail = matchRule(m, { name: 'test', match: { agent: 'a1', open_weight: false }, boost: 5 });
    expect(fail).toBe(0);
  });

  it('handles blocklist threshold', () => {
    const m: EnrichedModel = {
      agent: 'a1', id: 'm-bad', available: true, quotaOk: true, bench: null,
      effort: 'low', intents: ['coding']
    };
    // If a rule matches that defines the block, boost it to negative threshold
    const boost = matchRule(m, { name: 'test', match: { agent: 'a1' }, boost: BLOCKLIST_THRESHOLD });
    expect(boost).toBe(BLOCKLIST_THRESHOLD);
  });
});
