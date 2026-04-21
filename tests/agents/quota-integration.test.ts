import { describe, it, expect, vi } from 'vitest'
import { selectModel } from '../../src/agents/select'
import { BlockerError } from '../../src/agents/blockers'

vi.mock('../../src/agents/quota', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    loadQuotaCache: vi.fn().mockResolvedValue({}),
    getCachedOrProbeQuota: vi.fn(),
  };
});

import { getCachedOrProbeQuota } from '../../src/agents/quota'

describe('quota integration', () => {
  it('filters out agents with exhausted quota', async () => {
    // getCachedOrProbeQuota returns exhausted (true = quota gone, false = quota ok)
    vi.mocked(getCachedOrProbeQuota).mockImplementation(async (agent: any) => {
      return agent.name === 'exhausted-agent'
    })

    const opts = {
      benchProvider: { fetchBenches: vi.fn().mockResolvedValue([]) } as any,
      config: {
        intents: { coding: { benchCategories: ['coding'] } },
        expertRouter: { enabled: false },
        decisionCache: { enabled: false }
      },
      agents: [
        {
          name: 'good-agent',
          models: [{ id: 'm1', effort: 'low', intents: ['coding'] }],
          checkAvailable: 'true',
        },
        {
          name: 'exhausted-agent',
          models: [{ id: 'm2', effort: 'low', intents: ['coding'] }],
          checkAvailable: 'true',
        }
      ] as any
    }

    const decision = await selectModel({ intent: 'coding' }, opts)
    expect(decision.agent).toBe('good-agent')
  })

  it('throws BlockerError when all agents are exhausted', async () => {
    // getCachedOrProbeQuota returns exhausted=true means quota is gone
    vi.mocked(getCachedOrProbeQuota).mockResolvedValue(true)
    const opts = {
      benchProvider: { fetchBenches: vi.fn().mockResolvedValue([]) } as any,
      config: {
        intents: { coding: { benchCategories: ['coding'] } },
      },
      agents: [
        {
          name: 'exhausted-agent',
          models: [{ id: 'm2', effort: 'low', intents: ['coding'] }],
          checkAvailable: 'true',
        }
      ] as any
    }
    await expect(selectModel({ intent: 'coding' }, opts)).rejects.toThrow('all agents quota-exhausted')
  })
})
