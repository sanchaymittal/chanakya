/**
 * Integration test for CACHE_SCHEMA_VERSION wiring inside selectModel.
 *
 * The tautological tests in decision-cache-invalidation.test.ts verify that
 * hashContext is sensitive to the schemaVersion field — but they never invoke
 * selectModel. If a contributor deletes `schemaVersion: CACHE_SCHEMA_VERSION`
 * from select.ts those tests still pass.
 *
 * These tests call real selectModel end-to-end (sandboxed CHANAKYA_HOME tmpdir)
 * and assert:
 *   1. Call 1 → cache miss, decision written (putDecision called once).
 *   2. Call 2 (identical inputs) → cache hit, putDecision NOT called again.
 *   3. Call 3 (CACHE_SCHEMA_VERSION mocked to a different value) → cache miss,
 *      new entry written, proving the constant is wired into the key.
 *
 * Counter-test: decision1 equals decision2 (confirming call 2 was a real hit
 * and not a broken state where every call misses). Without this, a regression
 * that breaks caching entirely would silently pass the "call 3 differs" check.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { BenchProvider } from '../../src/bench/types'

// ---------------------------------------------------------------------------
// Module mocks (declared before imports; Vitest hoists vi.mock calls)
// ---------------------------------------------------------------------------

// Spy on putDecision / getFreshDecision so we can assert cache read/write.
// vi.fn(actual.X) delegates to the real implementation by default.
vi.mock('../../src/agents/decision-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/decision-cache')>()
  return {
    ...actual,
    putDecision: vi.fn(actual.putDecision),
    getFreshDecision: vi.fn(actual.getFreshDecision),
  }
})

vi.mock('../../src/agents/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/registry')>()
  return {
    ...actual,
    loadRegistry: vi.fn(),
  }
})

// Keep appendEvent as a no-op so tests don't need a live SQLite DB.
vi.mock('../../src/memory/sqlite', () => ({
  appendEvent: vi.fn(),
}))

import { selectModel } from '../../src/agents/select'
import { putDecision, getFreshDecision } from '../../src/agents/decision-cache'
import { loadRegistry } from '../../src/agents/registry'

// ---------------------------------------------------------------------------
// Stable fixtures (no real CLIs; `true` exits 0 so checkAvailable passes)
// ---------------------------------------------------------------------------

const mockBenchProvider: BenchProvider = {
  name: 'mock',
  fetchBenches: async (aliases: string[]) =>
    aliases.map(alias => ({
      alias,
      scores: {},
      categoryScores: { coding: 0.5 },
      fetchedAt: new Date().toISOString(),
      meta: { input_price_per_m: 1, output_price_per_m: 1 },
    })),
  listCategories: async () => ['coding'],
}

const mockRegistry = {
  agents: [
    {
      name: 'agent-alpha',
      cli: 'true',
      checkAvailable: 'true',
      quotaCheckCmd: null,
      models: [{ id: 'model-alpha-v1', effort: 'medium', intents: ['coding'] }],
    },
    {
      name: 'agent-beta',
      cli: 'true',
      checkAvailable: 'true',
      quotaCheckCmd: null,
      models: [{ id: 'model-beta-v1', effort: 'medium', intents: ['coding'] }],
    },
  ],
}

const mockConfig = {
  intents: {},
  scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 }, cost: { weight: 1 } },
  decisionCache: { enabled: true, ttlHours: 24 },
  priority: { rules: [] },
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('selectModel — CACHE_SCHEMA_VERSION integration', () => {
  let home: string

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-csv-'))
    process.env.CHANAKYA_HOME = home

    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)

    const realCache = await vi.importActual<typeof import('../../src/agents/decision-cache')>(
      '../../src/agents/decision-cache',
    )
    vi.mocked(putDecision).mockReset()
    vi.mocked(getFreshDecision).mockReset()
    vi.mocked(putDecision).mockImplementation(realCache.putDecision)
    vi.mocked(getFreshDecision).mockImplementation(realCache.getFreshDecision)
  })

  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('call 1 → cache miss (putDecision); call 2 same inputs → cache hit (no new write); call 3 w/ mocked CACHE_SCHEMA_VERSION → cache miss (new write)', async () => {
    const input = { intent: undefined, effort: 'medium', constraints: {} }
    const opts = { benchProvider: mockBenchProvider, config: mockConfig }

    // ----- Call 1: fresh cache — expect a miss then a write -----
    const decision1 = await selectModel(input, opts)
    expect(putDecision).toHaveBeenCalledTimes(1)
    expect(getFreshDecision).toHaveBeenCalledTimes(1)

    // ----- Call 2: identical inputs — expect a cache HIT, no new write -----
    const decision2 = await selectModel(input, opts)
    // Cache hit branch: getFreshDecision returns the stored entry → putDecision NOT called again.
    expect(putDecision).toHaveBeenCalledTimes(1)   // still 1, not 2
    expect(getFreshDecision).toHaveBeenCalledTimes(2)

    // Counter-test: call 2 is a genuine hit (same result), not a broken always-miss state.
    expect(decision1).toEqual(decision2)

    // ----- Call 3: change CACHE_SCHEMA_VERSION → key changes → cache miss → new write -----
    // Reset modules so select.ts re-imports decision-cache and captures the new constant value.
    vi.resetModules()
    vi.doMock('../../src/agents/decision-cache', async () => {
      const actual = await vi.importActual<typeof import('../../src/agents/decision-cache')>(
        '../../src/agents/decision-cache',
      )
      return {
        ...actual,
        CACHE_SCHEMA_VERSION: 999,           // bumped value → different cache key
        putDecision: vi.fn(actual.putDecision),
        getFreshDecision: vi.fn(actual.getFreshDecision),
      }
    })
    vi.doMock('../../src/agents/registry', async () => {
      const actual = await vi.importActual<typeof import('../../src/agents/registry')>(
        '../../src/agents/registry',
      )
      return { ...actual, loadRegistry: vi.fn().mockResolvedValue(mockRegistry) }
    })
    vi.doMock('../../src/memory/sqlite', () => ({ appendEvent: vi.fn() }))

    const { selectModel: selectModelV2 } = await import('../../src/agents/select')
    const { putDecision: putV2, getFreshDecision: getV2 } = await import('../../src/agents/decision-cache')

    const decision3 = await selectModelV2(input, opts)

    // The bumped schema version produces a cache miss → new write.
    expect(putV2).toHaveBeenCalledTimes(1)
    // The old key (from calls 1+2) didn't match → getV2 returned null → fallback wrote new entry.
    expect(getV2).toHaveBeenCalledTimes(1)

    // decision3 is still a valid pick (same scorer output, just not from cache).
    expect(decision3.agent).toBeDefined()
    expect(decision3.model).toBeDefined()
  })
})
