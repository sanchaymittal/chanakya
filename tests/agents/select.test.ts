import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { selectModel } from '../../src/agents/select'

describe('selectModel', () => {
  let home: string
  const expertRunner = vi.fn()
  const benchProvider = {
    name: 'stub',
    async fetchBenches(ids: string[]) {
      return ids.map(id => ({
        alias: id, scores: {}, categoryScores: { coding: id === 'good' ? 0.9 : 0.4 },
        fetchedAt: new Date().toISOString(), meta: { input_price_per_m: id === 'cheap' ? 1e6 : 9e6 },
      }))
    },
    async listCategories() { return ['coding'] },
  }
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-sel-'))
    process.env.CHANAKYA_HOME = home
    expertRunner.mockReset()
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  const baseConfig = {
    cacheTtlDays: 7, decisionCache: { enabled: true, ttlHours: 24 },
    scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
    intents: { coding: { benchCategories: ['coding'] } },
    expertRouter: { enabled: true, agent: 'e', model: 'em', temperature: 0, timeoutMs: 1000, fallbacks: [] },
    priority: { rules: [] },
  }
  const agents = [
    { name: 'a', checkAvailable: 'true', models: [
      { id: 'good', effort: 'medium', intents: ['coding'] },
      { id: 'bad',  effort: 'medium', intents: ['coding'] },
    ] },
  ]

  it('expert is called once across 5 identical calls (decision-cache)', async () => {
    expertRunner.mockResolvedValue(JSON.stringify({ agent: 'a', model: 'good', reason: 'top' }))
    for (let i = 0; i < 5; i++) {
      const d = await selectModel(
        { intent: 'coding', effort: 'medium' },
        { agents, config: baseConfig as any, benchProvider, expertRunner }
      )
      expect(d.agent).toBe('a')
      expect(d.model).toBe('good')
    }
    expect(expertRunner).toHaveBeenCalledTimes(1)
  })

  it('returns deterministic-fallback with source label when expert unreachable', async () => {
    expertRunner.mockRejectedValue(new Error('down'))
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: baseConfig as any, benchProvider, expertRunner }
    )
    expect(d.source).toBe('deterministic-fallback')
  })

  it('throws BlockerError when no agents available', async () => {
    const none = [{ ...agents[0], checkAvailable: 'false' }]
    await expect(selectModel(
      { intent: 'coding' },
      { agents: none, config: baseConfig as any, benchProvider, expertRunner }
    )).rejects.toMatchObject({ code: 'no-agents-available' })
  })

  it('throws unknown-intent when intent missing from config.intents', async () => {
    await expect(selectModel(
      { intent: 'podcasting' },
      { agents, config: baseConfig as any, benchProvider, expertRunner }
    )).rejects.toMatchObject({ code: 'unknown-intent' })
  })

  it('falls through to default selection when config.intents is empty (no config file scenario)', async () => {
    // This is the --agent auto with no config.json case:
    // intents: {} must NOT throw unknown-intent; should succeed with deterministic fallback.
    expertRunner.mockRejectedValue(new Error('down'))
    const emptyIntentsConfig = { ...baseConfig, intents: {}, expertRouter: { enabled: false } }
    const d = await selectModel(
      { intent: 'fix the login page', effort: 'medium' },
      { agents, config: emptyIntentsConfig as any, benchProvider, expertRunner }
    )
    expect(d.agent).toBe('a')
    expect(d.source).toBe('deterministic-fallback')
  })

  it('falls through to default selection when config is empty object (no config file scenario)', async () => {
    // config: {} — simulates loadChanakyaConfig() returning {} when file is absent.
    // Must not throw unknown-intent regardless of the intent string.
    expertRunner.mockRejectedValue(new Error('down'))
    const d = await selectModel(
      { intent: 'any free-form prompt here', effort: 'medium' },
      { agents, config: {} as any, benchProvider, expertRunner }
    )
    expect(d.agent).toBe('a')
    expect(d.source).toBe('deterministic-fallback')
  })

  it('routes to mapped intent when config.intents is populated and intent matches', async () => {
    // When intents map is populated AND the intent matches a key, selection succeeds normally.
    expertRunner.mockResolvedValue(JSON.stringify({ agent: 'a', model: 'good', reason: 'top' }))
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: baseConfig as any, benchProvider, expertRunner }
    )
    expect(d.agent).toBe('a')
    expect(d.model).toBe('good')
  })
})
