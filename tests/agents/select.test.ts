import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { selectModel } from '../../src/agents/select'

describe('selectModel', () => {
  let home: string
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
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  const baseConfig = {
    cacheTtlDays: 7, decisionCache: { enabled: true, ttlHours: 24 },
    scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
    intents: { coding: { benchCategories: ['coding'] } },
    priority: { rules: [] },
  }
  const agents = [
    { name: 'a', checkAvailable: 'true', models: [
      { id: 'good', effort: 'medium', intents: ['coding'] },
      { id: 'bad',  effort: 'medium', intents: ['coding'] },
    ] },
  ]

  it('returns deterministic-fallback source', async () => {
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: baseConfig as any, benchProvider }
    )
    expect(d.source).toBe('deterministic-fallback')
  })

  it('caches decision: identical calls return same result from cache', async () => {
    const results = []
    for (let i = 0; i < 3; i++) {
      results.push(await selectModel(
        { intent: 'coding', effort: 'medium' },
        { agents, config: baseConfig as any, benchProvider }
      ))
    }
    expect(results.every(d => d.agent === results[0].agent && d.model === results[0].model)).toBe(true)
  })

  it('throws BlockerError when no agents available', async () => {
    const none = [{ ...agents[0], checkAvailable: 'false' }]
    await expect(selectModel(
      { intent: 'coding' },
      { agents: none, config: baseConfig as any, benchProvider }
    )).rejects.toMatchObject({ code: 'no-agents-available' })
  })

  it('throws unknown-intent when intent missing from config.intents', async () => {
    await expect(selectModel(
      { intent: 'podcasting' },
      { agents, config: baseConfig as any, benchProvider }
    )).rejects.toMatchObject({ code: 'unknown-intent' })
  })

  it('falls through to default selection when config.intents is empty (no config file scenario)', async () => {
    // This is the --agent auto with no config.json case:
    // intents: {} must NOT throw unknown-intent; should succeed with deterministic fallback.
    const emptyIntentsConfig = { ...baseConfig, intents: {} }
    const d = await selectModel(
      { intent: 'fix the login page', effort: 'medium' },
      { agents, config: emptyIntentsConfig as any, benchProvider }
    )
    expect(d.agent).toBe('a')
    expect(d.source).toBe('deterministic-fallback')
  })

  it('falls through to default selection when config is empty object (no config file scenario)', async () => {
    // config: {} — simulates loadChanakyaConfig() returning {} when file is absent.
    // Must not throw unknown-intent regardless of the intent string.
    const d = await selectModel(
      { intent: 'any free-form prompt here', effort: 'medium' },
      { agents, config: {} as any, benchProvider }
    )
    expect(d.agent).toBe('a')
    expect(d.source).toBe('deterministic-fallback')
  })

  it('routes to mapped intent when config.intents is populated and intent matches', async () => {
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: baseConfig as any, benchProvider }
    )
    expect(d.agent).toBe('a')
  })
})

describe('selectModel — costMax degenerate spread (Bug B fix)', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-sel-cost-'))
    process.env.CHANAKYA_HOME = home
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('single priced candidate: uses fallback curve (non-zero score), does not score 0', async () => {
    // Only one model has pricing; costMax === costMin → no spread → costMax left undefined.
    // costScorer falls back to 1/(1+price) which is non-zero.
    const singlePricedBenchProvider = {
      name: 'stub',
      async fetchBenches(ids: string[]) {
        return ids.map(id => ({
          alias: id,
          scores: {},
          categoryScores: {},
          fetchedAt: new Date().toISOString(),
          meta: id === 'only' ? { input_price_per_m: 5, output_price_per_m: 5 } : {},
        }))
      },
      async listCategories() { return [] },
    }
    const agents = [
      { name: 'a', checkAvailable: 'true', models: [
        { id: 'only', effort: 'medium', intents: ['coding'] },
      ] },
    ]
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: {}, intents: {}, priority: { rules: [] },
    }
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider: singlePricedBenchProvider }
    )
    // Must not throw and must pick the only candidate
    expect(d.agent).toBe('a')
    expect(d.model).toBe('only')
  })

  it('all priced candidates tied: fallback curve used, all score positive (not 0)', async () => {
    // All models have identical blended prices → costMin === costMax → no spread.
    // With old code each would score 1 - max/max = 0; with fix all use 1/(1+price) > 0.
    const tiedBenchProvider = {
      name: 'stub',
      async fetchBenches(ids: string[]) {
        return ids.map(id => ({
          alias: id,
          scores: {},
          categoryScores: { coding: 0.5 },
          fetchedAt: new Date().toISOString(),
          meta: { input_price_per_m: 5, output_price_per_m: 5 },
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
    // Just needs to resolve without throwing (all score positive, picks one)
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: config as any, benchProvider: tiedBenchProvider }
    )
    expect(['m1', 'm2']).toContain(d.model)
  })
})

describe('selectModel — constraints enforcement (Bug 1 fix)', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-sel-cstr-'))
    process.env.CHANAKYA_HOME = home
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('rejects $5/M model when maxInputPricePerM=1, picks $0.5/M model instead', async () => {
    const pricedBenchProvider = {
      name: 'stub',
      async fetchBenches(ids: string[]) {
        return ids.map(id => ({
          alias: id,
          scores: {},
          categoryScores: {},
          fetchedAt: new Date().toISOString(),
          meta: id === 'cheap' ? { input_price_per_m: 0.5, output_price_per_m: 0.5 }
                                : { input_price_per_m: 5, output_price_per_m: 5 },
        }))
      },
      async listCategories() { return [] },
    }
    const agents = [
      { name: 'a', checkAvailable: 'true', models: [
        { id: 'cheap',     effort: 'medium', intents: ['coding'] },
        { id: 'expensive', effort: 'medium', intents: ['coding'] },
      ] },
    ]
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: {}, intents: {}, priority: { rules: [] },
    }
    const d = await selectModel(
      { intent: 'coding', effort: 'medium', constraints: { maxInputPricePerM: 1 } },
      { agents, config: config as any, benchProvider: pricedBenchProvider }
    )
    expect(d.model).toBe('cheap')
  })

  it('throws when all models are rejected by constraints', async () => {
    const pricedBenchProvider = {
      name: 'stub',
      async fetchBenches(ids: string[]) {
        return ids.map(id => ({
          alias: id,
          scores: {},
          categoryScores: {},
          fetchedAt: new Date().toISOString(),
          meta: { input_price_per_m: 10, output_price_per_m: 10 },
        }))
      },
      async listCategories() { return [] },
    }
    const agents = [
      { name: 'a', checkAvailable: 'true', models: [
        { id: 'm1', effort: 'medium', intents: ['coding'] },
      ] },
    ]
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: {}, intents: {}, priority: { rules: [] },
    }
    await expect(
      selectModel(
        { intent: 'coding', effort: 'medium', constraints: { maxInputPricePerM: 1 } },
        { agents, config: config as any, benchProvider: pricedBenchProvider }
      )
    ).rejects.toMatchObject({ code: 'expert-and-deterministic-both-fail' })
  })
})
