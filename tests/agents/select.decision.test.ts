import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('../../src/memory/sqlite', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/memory/sqlite')>()
  return { ...original, appendEvent: vi.fn().mockReturnValue(1) }
})

import { selectModel } from '../../src/agents/select'
import { appendEvent } from '../../src/memory/sqlite'

const benchProvider = {
  name: 'stub',
  async fetchBenches(ids: string[]) {
    return ids.map(id => ({
      alias: id, scores: {}, categoryScores: { coding: 0.5 },
      fetchedAt: new Date().toISOString(), meta: {},
    }))
  },
  async listCategories() { return ['coding'] },
}

const agents = [
  { name: 'a', checkAvailable: 'true', models: [
    { id: 'm1', effort: 'medium', intents: ['coding'] },
    { id: 'm2', effort: 'medium', intents: ['coding'] },
  ] },
]

const config = {
  cacheTtlDays: 7, decisionCache: { enabled: false },
  scorers: {}, intents: {}, priority: { rules: [] },
}

describe('selectModel — task:decision event (M.7)', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-sel-evt-'))
    process.env.CHANAKYA_HOME = home
    vi.mocked(appendEvent).mockClear()
  })

  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('emits task:decision exactly once when runId provided', async () => {
    await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider, runId: 'run-1', taskId: 't1', threadId: 'th1' },
    )
    const calls = vi.mocked(appendEvent).mock.calls.filter(c => c[1] === 'task:decision')
    expect(calls).toHaveLength(1)
  })

  it('does NOT call appendEvent when runId is omitted', async () => {
    await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider },
    )
    expect(vi.mocked(appendEvent).mock.calls.filter(c => c[1] === 'task:decision')).toHaveLength(0)
  })

  it('payload includes picked, source, candidates, weights', async () => {
    await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider, runId: 'run-2', taskId: 't2' },
    )
    const [, type, payload] = vi.mocked(appendEvent).mock.calls.find(c => c[1] === 'task:decision')!
    expect(type).toBe('task:decision')
    const p = payload as any
    expect(p.picked).toMatchObject({ agent: expect.any(String), model: expect.any(String) })
    expect(p.source).toBe('deterministic-fallback')
    expect(Array.isArray(p.candidates)).toBe(true)
    expect(p.candidates.length).toBeGreaterThanOrEqual(1)
    expect(p.weights).toBeDefined()
  })

  it('each candidate has agent, model, totalScore, scores object', async () => {
    await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider, runId: 'run-3' },
    )
    const [, , payload] = vi.mocked(appendEvent).mock.calls.find(c => c[1] === 'task:decision')!
    const p = payload as any
    for (const c of p.candidates) {
      expect(typeof c.agent).toBe('string')
      expect(typeof c.model).toBe('string')
      expect(typeof c.totalScore).toBe('number')
      expect(c.scores).toBeDefined()
    }
  })

  it('cache-hit path: candidates is empty array', async () => {
    const cachedConfig = { ...config, decisionCache: { enabled: true, ttlHours: 24 } }
    // First call populates cache
    await selectModel(
      { effort: 'medium' },
      { agents, config: cachedConfig as any, benchProvider, runId: 'run-c1' },
    )
    vi.mocked(appendEvent).mockClear()
    // Second call hits cache
    await selectModel(
      { effort: 'medium' },
      { agents, config: cachedConfig as any, benchProvider, runId: 'run-c2' },
    )
    const calls = vi.mocked(appendEvent).mock.calls.filter(c => c[1] === 'task:decision')
    expect(calls).toHaveLength(1)
    const p = calls[0][2] as any
    expect(p.source).toBe('cache-hit')
    expect(p.candidates).toEqual([])
  })
})
