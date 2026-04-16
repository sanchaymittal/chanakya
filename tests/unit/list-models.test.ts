import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/agents/registry', () => ({
  loadRegistry: vi.fn(),
  EFFORT_ORDER: ['low', 'medium', 'high', 'xhigh', 'max'],
}))
vi.mock('../../src/agents/quota', () => ({
  loadQuotaCache: vi.fn().mockResolvedValue({}),
  getCachedOrProbeQuota: vi.fn().mockResolvedValue(false),
}))
vi.mock('child_process', () => ({
  exec: vi.fn((cmd: string, cb: Function) => {
    cb(null, '/usr/bin/gemini', '')
  }),
}))

import { loadRegistry } from '../../src/agents/registry'
import type { Registry } from '../../src/agents/registry'

const mockRegistry: Registry = {
  agents: [
    {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'which gemini',
      quotaCheckCmd: "gemini -p 'hi' 2>&1",
      quotaErrorPattern: 'quota',
      quotaCheckTTLHours: 6,
      models: [
        { id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] },
        { id: 'gemini-3.1-pro-preview', effort: 'high', intents: ['coding', 'reasoning'] },
      ],
    },
    {
      name: 'claude-code',
      cli: 'claude',
      checkAvailable: 'which claude',
      quotaCheckCmd: null,
      models: [
        { id: 'claude-sonnet-4-6', effort: 'medium', intents: ['coding', 'reviewing', 'text'] },
        { id: 'claude-opus-4-6', effort: 'xhigh', intents: ['coding', 'reasoning'] },
      ],
    },
  ],
}

describe('listModels', () => {
  beforeEach(() => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry)
  })

  it('returns all models when no filters given', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({})
    expect(results).toHaveLength(4)
  })

  it('filters by intent', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ intent: 'reasoning' })
    const ids = results.map((r) => r.model)
    expect(ids).toContain('gemini-3.1-pro-preview')
    expect(ids).toContain('claude-opus-4-6')
    expect(ids).not.toContain('gemini-3.1-flash-lite-preview')
  })

  it('filters by exact effort tier', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ effort: 'medium' })
    expect(results[0].model).toBe('claude-sonnet-4-6')
  })

  it('available + quota-ok entries appear before exhausted', async () => {
    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    vi.mocked(getCachedOrProbeQuota).mockImplementation(async (agent) =>
      agent.name === 'gemini'
    )
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ intent: 'coding' })
    const firstAgent = results[0].agent
    expect(firstAgent).toBe('claude-code')
  })

  it('sorts by effort distance when effort filter given, medium models first then adjacent', async () => {
    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    vi.mocked(getCachedOrProbeQuota).mockResolvedValue(false)
    const { listModels } = await import('../../src/agents/list')
    // EFFORT_ORDER: ['low', 'medium', 'high', 'xhigh', 'max']
    // models: flash-lite=low(dist=1), pro=high(dist=1), sonnet=medium(dist=0), opus=xhigh(dist=2)
    const results = await listModels({ effort: 'medium' })
    expect(results[0].model).toBe('claude-sonnet-4-6') // distance 0
    const ids = results.map((r) => r.model)
    // distance-0 model must come before distance-1 and distance-2 models
    const sonnetIdx = ids.indexOf('claude-sonnet-4-6')
    const flashIdx = ids.indexOf('gemini-3.1-flash-lite-preview')
    const proIdx = ids.indexOf('gemini-3.1-pro-preview')
    const opusIdx = ids.indexOf('claude-opus-4-6')
    expect(sonnetIdx).toBeLessThan(flashIdx)
    expect(sonnetIdx).toBeLessThan(proIdx)
    expect(sonnetIdx).toBeLessThan(opusIdx)
    expect(flashIdx).toBeLessThan(opusIdx)
    expect(proIdx).toBeLessThan(opusIdx)
    // verify effortDistance is exposed in results
    expect(results[0].effortDistance).toBe(0)
    expect(results[results.length - 1].effortDistance).toBe(2)
  })

  it('all available+quota-ok entries appear before all exhausted entries', async () => {
    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    // gemini is exhausted (returns true), claude-code is ok (returns false)
    vi.mocked(getCachedOrProbeQuota).mockImplementation(async (agent) =>
      agent.name === 'gemini'
    )
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({})
    const okEntries = results.filter((r) => r.available && r.quotaOk)
    const exhaustedEntries = results.filter((r) => !r.quotaOk)
    // all ok entries must appear before all exhausted entries
    expect(okEntries.length).toBeGreaterThan(0)
    expect(exhaustedEntries.length).toBeGreaterThan(0)
    const lastOkIdx = Math.max(...okEntries.map((r) => results.indexOf(r)))
    const firstExhaustedIdx = Math.min(...exhaustedEntries.map((r) => results.indexOf(r)))
    expect(lastOkIdx).toBeLessThan(firstExhaustedIdx)
    // specifically: both claude-code models appear before both gemini models
    for (const ok of okEntries) {
      expect(ok.agent).toBe('claude-code')
    }
    for (const ex of exhaustedEntries) {
      expect(ex.agent).toBe('gemini')
    }
  })
})
