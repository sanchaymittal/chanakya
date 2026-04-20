import { describe, it, expect, vi } from 'vitest'
import { selectModel } from '../../src/agents/select'
import { BlockerError } from '../../src/agents/blockers'

vi.mock('../../src/agents/scorers/quota', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    getCachedOrProbeQuota: vi.fn(),
  };
});

import { getCachedOrProbeQuota } from '../../src/agents/scorers/quota'

describe('quota integration', () => {
  it('filters out agents with exhausted quota', async () => {
    vi.mocked(getCachedOrProbeQuota).mockImplementation(async (name) => {
      return name !== 'exhausted-agent'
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
    vi.mocked(getCachedOrProbeQuota).mockResolvedValue(false)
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
