import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { askExpert } from '../../src/agents/router-expert'

describe('askExpert', () => {
  let origSpawn: any
  beforeEach(() => {
    origSpawn = process.env.CHANAKYA_EXPERT_ROUTER
  })
  afterEach(() => {
    if (origSpawn === undefined) delete process.env.CHANAKYA_EXPERT_ROUTER
    else process.env.CHANAKYA_EXPERT_ROUTER = origSpawn
  })

  it('refuses to spawn when recursion guard is set', async () => {
    process.env.CHANAKYA_EXPERT_ROUTER = '1'
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [], task: { intent: 'coding' } as any,
    })
    expect(res).toBeNull()
  })

  it('parses valid JSON {agent,model,reason} from expert stdout', async () => {
    const runner = vi.fn(async () => JSON.stringify({ agent: 'a', model: 'm', reason: 'because' }))
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [{ agent: 'a', id: 'm', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res).toMatchObject({ agent: 'a', model: 'm', source: 'expert' })
  })

  it('returns null if expert picks a model not in candidates', async () => {
    const runner = vi.fn(async () => JSON.stringify({ agent: 'a', model: 'not-in-list', reason: '' }))
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [{ agent: 'a', id: 'm', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res).toBeNull()
  })

  it('uses fallbacks on primary failure', async () => {
    const runner = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(JSON.stringify({ agent: 'b', model: 'n', reason: 'ok' }))
    const res = await askExpert({
      expert: {
        agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000,
        fallbacks: [{ agent: 'f', model: 'g' }],
      },
      candidates: [{ agent: 'b', id: 'n', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res?.agent).toBe('b')
    expect(runner).toHaveBeenCalledTimes(2)
  })
})
