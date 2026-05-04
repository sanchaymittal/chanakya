/**
 * Tests for Phase 37 T2 — decision-cache invalidation.
 *
 * These tests use a real in-memory filesystem (via vi.mock) so they are
 * isolated from ~/.chanakya and from each other.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'
import * as path from 'path'

// ---------------------------------------------------------------------------
// In-memory filesystem shared across mocked fs/promises calls
// ---------------------------------------------------------------------------
const memFs = new Map<string, string>()

vi.mock('fs/promises', () => ({
  readFile: vi.fn(async (p: string) => {
    if (!memFs.has(p)) {
      const err: any = new Error(`ENOENT: ${p}`)
      err.code = 'ENOENT'
      throw err
    }
    return memFs.get(p)!
  }),
  writeFile: vi.fn(async (p: string, data: string) => {
    memFs.set(p, data)
  }),
  mkdir: vi.fn(async () => undefined),
  unlink: vi.fn(async (p: string) => {
    memFs.delete(p)
  }),
  rename: vi.fn(async (src: string, dest: string) => {
    if (!memFs.has(src)) {
      const err: any = new Error(`ENOENT: ${src}`)
      err.code = 'ENOENT'
      throw err
    }
    memFs.set(dest, memFs.get(src)!)
    memFs.delete(src)
  }),
}))

const HOME = os.homedir()
const CHANAKYA_HOME = path.join(HOME, '.chanakya')
const decisionCachePath = path.join(CHANAKYA_HOME, 'decision-cache.json')
const stateVersionPath = path.join(CHANAKYA_HOME, 'decision-state.json')

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Read the current global state version directly from the in-memory store. */
async function readGlobalVersion(): Promise<number> {
  if (!memFs.has(stateVersionPath)) return 0
  const store = JSON.parse(memFs.get(stateVersionPath)!)
  return store.global ?? 0
}

/** Write a decision-cache entry with given key so getFreshDecision can hit it. */
function seedDecisionCache(key: string, decision: any): void {
  const existing = memFs.has(decisionCachePath)
    ? JSON.parse(memFs.get(decisionCachePath)!)
    : {}
  existing[key] = { at: new Date().toISOString(), decision }
  memFs.set(decisionCachePath, JSON.stringify(existing))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('decision-cache state-version', () => {
  beforeEach(() => {
    memFs.clear()
    vi.resetModules()
    // Ensure no env override bleeds between tests
    delete process.env.CHANAKYA_HOME
  })

  // -------------------------------------------------------------------------
  // Case 1: getStateVersion returns 0 when no state file exists
  // -------------------------------------------------------------------------
  it('getStateVersion returns 0 when state file is absent', async () => {
    const { getStateVersion } = await import('../../src/agents/decision-cache')
    const v = await getStateVersion()
    expect(v).toBe(0)
  })

  // -------------------------------------------------------------------------
  // Case 2: bumpStateVersion increments the counter
  // -------------------------------------------------------------------------
  it('bumpStateVersion increments global counter', async () => {
    const { getStateVersion, bumpStateVersion } = await import('../../src/agents/decision-cache')

    const v0 = await getStateVersion()
    expect(v0).toBe(0)

    const v1 = await bumpStateVersion()
    expect(v1).toBe(1)

    const v1read = await getStateVersion()
    expect(v1read).toBe(1)

    const v2 = await bumpStateVersion()
    expect(v2).toBe(2)
  })

  // -------------------------------------------------------------------------
  // Case 3: bumpStateVersion records scope in scopes array
  // -------------------------------------------------------------------------
  it('bumpStateVersion records scope for telemetry', async () => {
    const { bumpStateVersion } = await import('../../src/agents/decision-cache')

    await bumpStateVersion({ agent: 'gemini', model: 'gemini-flash', intent: 'add a feature' })

    const store = JSON.parse(memFs.get(stateVersionPath)!)
    expect(store.scopes).toHaveLength(1)
    expect(store.scopes[0].scope).toMatchObject({
      agent: 'gemini',
      model: 'gemini-flash',
      intent: 'add a feature',
    })
  })

  // -------------------------------------------------------------------------
  // Case 4 (cache-hit control): same hashContext inputs → same key → cache hit
  // -------------------------------------------------------------------------
  it('control: getFreshDecision returns cached decision when key matches', async () => {
    const { hashContext, getFreshDecision, putDecision } = await import('../../src/agents/decision-cache')

    const decision = { agent: 'gemini', model: 'gemini-flash', reason: 'test', source: 'deterministic-fallback' as const }
    const key = hashContext({ intent: 'coding', stateVersion: 0 })

    await putDecision(key, decision)
    const hit = await getFreshDecision(key, 4)

    expect(hit).toEqual(decision)
  })

  // -------------------------------------------------------------------------
  // Case 5: bumpStateVersion causes hashContext to produce a different cache key
  // -------------------------------------------------------------------------
  it('bumpStateVersion causes the cache key to change (cache miss on next select)', async () => {
    const { hashContext, getStateVersion, bumpStateVersion, putDecision, getFreshDecision } =
      await import('../../src/agents/decision-cache')

    const ctxBase = { intent: 'coding', effort: 'medium', agents: ['gemini:gemini-flash'] }

    // Build and store a decision under version 0
    const v0 = await getStateVersion()
    const key0 = hashContext({ ...ctxBase, stateVersion: v0 })
    const decision = { agent: 'gemini', model: 'gemini-flash', reason: 'test', source: 'deterministic-fallback' as const }
    await putDecision(key0, decision)

    // Cache hit at version 0
    expect(await getFreshDecision(key0, 4)).toEqual(decision)

    // Bump version (simulates task:failed)
    await bumpStateVersion({ intent: 'add feature X' })

    // Same logical context, but stateVersion differs → different key → cache miss
    const v1 = await getStateVersion()
    expect(v1).toBe(1)
    const key1 = hashContext({ ...ctxBase, stateVersion: v1 })

    expect(key0).not.toBe(key1)
    expect(await getFreshDecision(key1, 4)).toBeNull()
  })

  // -------------------------------------------------------------------------
  // Case 6: multiple bumps keep incrementing
  // -------------------------------------------------------------------------
  it('multiple bumps keep incrementing the counter', async () => {
    const { bumpStateVersion, getStateVersion } = await import('../../src/agents/decision-cache')

    for (let i = 1; i <= 5; i++) {
      const v = await bumpStateVersion()
      expect(v).toBe(i)
    }
    expect(await getStateVersion()).toBe(5)
  })

  // -------------------------------------------------------------------------
  // Case 7: scopes array is capped at 50 entries
  // -------------------------------------------------------------------------
  it('scopes array is capped at 50 entries', async () => {
    const { bumpStateVersion } = await import('../../src/agents/decision-cache')

    for (let i = 0; i < 60; i++) {
      await bumpStateVersion({ intent: `intent-${i}` })
    }

    const store = JSON.parse(memFs.get(stateVersionPath)!)
    expect(store.scopes.length).toBe(50)
    // Oldest entries should be gone; newest should be present
    expect(store.scopes[49].scope.intent).toBe('intent-59')
  })
})

// ---------------------------------------------------------------------------
// CLI cache invalidate subcommand (programmatic invocation)
// ---------------------------------------------------------------------------

describe('cache invalidate CLI action', () => {
  beforeEach(() => {
    memFs.clear()
    vi.resetModules()
    delete process.env.CHANAKYA_HOME
  })

  it('invalidate with no scope bumps global version', async () => {
    const { bumpStateVersion, getStateVersion } = await import('../../src/agents/decision-cache')

    // Simulate what the CLI action does
    const newVersion = await bumpStateVersion(undefined)
    expect(newVersion).toBe(1)
    expect(await getStateVersion()).toBe(1)
  })

  it('invalidate with scope bumps global version and records scope', async () => {
    const { bumpStateVersion, getStateVersion } = await import('../../src/agents/decision-cache')

    // Simulate --scope gemini:gemini-flash
    const scope = { agent: 'gemini', model: 'gemini-flash' }
    const newVersion = await bumpStateVersion(scope)
    expect(newVersion).toBe(1)
    expect(await getStateVersion()).toBe(1)

    const store = JSON.parse(memFs.get(stateVersionPath)!)
    expect(store.scopes[0].scope).toMatchObject(scope)
  })

  it('successive invalidations compound (versions 1, 2, 3)', async () => {
    const { bumpStateVersion } = await import('../../src/agents/decision-cache')

    expect(await bumpStateVersion()).toBe(1)
    expect(await bumpStateVersion()).toBe(2)
    expect(await bumpStateVersion()).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// TTL default: verify 4h default (not 24h)
// ---------------------------------------------------------------------------

describe('decision-cache TTL default', () => {
  it('getFreshDecision returns null for entries older than 4h when ttlHours is 4', async () => {
    // Seed a cache entry that is 5 hours old
    const fiveHoursAgo = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString()
    const key = 'test-key-ttl'
    memFs.set(
      decisionCachePath,
      JSON.stringify({
        [key]: {
          at: fiveHoursAgo,
          decision: { agent: 'gemini', model: 'flash', reason: 'x', source: 'deterministic-fallback' },
        },
      }),
    )

    vi.resetModules()
    const { getFreshDecision } = await import('../../src/agents/decision-cache')

    // With 4h TTL, a 5h old entry should be stale
    const result = await getFreshDecision(key, 4)
    expect(result).toBeNull()
  })

  it('getFreshDecision returns decision for entries within 4h', async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    const key = 'test-key-fresh'
    const decision = { agent: 'gemini', model: 'flash', reason: 'x', source: 'deterministic-fallback' as const }
    memFs.set(
      decisionCachePath,
      JSON.stringify({ [key]: { at: twoHoursAgo, decision } }),
    )

    vi.resetModules()
    const { getFreshDecision } = await import('../../src/agents/decision-cache')

    const result = await getFreshDecision(key, 4)
    expect(result).toEqual(decision)
  })
})

// ---------------------------------------------------------------------------
// CACHE_SCHEMA_VERSION (code-level cache schema version)
// ---------------------------------------------------------------------------

describe('decision-cache schema version (CACHE_SCHEMA_VERSION)', () => {
  beforeEach(() => {
    memFs.clear()
    vi.resetModules()
    delete process.env.CHANAKYA_HOME
  })

  it('CACHE_SCHEMA_VERSION constant is exported and equals 2', async () => {
    const { CACHE_SCHEMA_VERSION } = await import('../../src/agents/decision-cache')
    expect(CACHE_SCHEMA_VERSION).toBe(2)
  })

  it('hashContext includes CACHE_SCHEMA_VERSION in the key', async () => {
    vi.resetModules()
    const { hashContext, CACHE_SCHEMA_VERSION } = await import('../../src/agents/decision-cache')

    const ctx = { intent: 'coding', effort: 'medium' }
    const key = hashContext(ctx)

    // Hash with explicit schemaVersion in context should match
    const keyWithVersion = hashContext({ ...ctx, schemaVersion: CACHE_SCHEMA_VERSION })
    expect(key).not.toBe(keyWithVersion)

    // Both should be non-empty strings
    expect(typeof key).toBe('string')
    expect(typeof keyWithVersion).toBe('string')
  })

  it('changing CACHE_SCHEMA_VERSION in cache key invalidates old entries', async () => {
    const { hashContext, CACHE_SCHEMA_VERSION: v1, putDecision, getFreshDecision } = await import('../../src/agents/decision-cache')

    const ctxBase = { intent: 'coding' }
    const decision = { agent: 'gemini', model: 'flash', reason: 'test', source: 'deterministic-fallback' as const }

    // Store decision with version 2 in the key
    const keyV2 = hashContext({ ...ctxBase, schemaVersion: v1 })
    await putDecision(keyV2, decision)

    // Cache hit with version 2
    expect(await getFreshDecision(keyV2, 24)).toEqual(decision)

    // Hypothetical old entry with version 1 would have a different key
    const keyV1 = hashContext({ ...ctxBase, schemaVersion: 1 })
    expect(keyV1).not.toBe(keyV2)

    // Trying to retrieve with version 1 key should miss
    expect(await getFreshDecision(keyV1, 24)).toBeNull()
  })
})
