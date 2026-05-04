import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { BenchProvider } from '../../src/bench/types'

// Mock selectModel as a wrapper around the real impl. Tests that want
// deterministic scorer output (F1, F2) override per-call with
// mockResolvedValueOnce. Tests that want to exercise the actual cache-skip
// guards inside selectModel (F3) leave it un-overridden, which causes the
// vi.fn(actual) wrapper to delegate to the real implementation.
vi.mock('../../src/agents/select', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/select')>()
  return {
    ...actual,
    selectModel: vi.fn(actual.selectModel),
  }
})

// Mock the registry loader so the catalog filter logic has a stable agent list
// without touching the user's ~/.chanakya files.
vi.mock('../../src/agents/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/registry')>()
  return {
    ...actual,
    loadRegistry: vi.fn(),
  }
})

// Wrap the decision-cache helpers so we can assert read/write call patterns.
// vi.fn(actual.X) delegates to the real implementation by default. selectModel
// will hit the actual file-backed cache (sandboxed via CHANAKYA_HOME tmpdir),
// so the `!opts.isPinned` guards at select.ts cache read/write are genuinely
// exercised.
vi.mock('../../src/agents/decision-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/decision-cache')>()
  return {
    ...actual,
    putDecision: vi.fn(actual.putDecision),
    getFreshDecision: vi.fn(actual.getFreshDecision),
  }
})

import { selectAgent } from '../../src/agents/catalog'
import { selectModel } from '../../src/agents/select'
import { loadRegistry } from '../../src/agents/registry'
import { putDecision, getFreshDecision } from '../../src/agents/decision-cache'

const mockBenchProvider: BenchProvider = {
  name: 'mock',
  fetchBenches: async (aliases: string[]) => aliases.map(alias => ({
    alias,
    scores: {},
    categoryScores: { coding: 0.5 },
    fetchedAt: new Date().toISOString(),
    meta: { input_price_per_m: 1, output_price_per_m: 1 },
  })),
  listCategories: async () => ['coding'],
}

// `checkAvailable: 'true'` → unix `true` exits 0 → runCheck returns true.
// `quotaCheckCmd: null` → probeQuota short-circuits to false (not exhausted).
// This avoids touching real CLIs while still letting selectModel run end-to-end.
const mockRegistry = {
  agents: [
    {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'true',
      quotaCheckCmd: null,
      models: [{ id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] }],
    },
    {
      name: 'claude-code',
      cli: 'claude',
      checkAvailable: 'true',
      quotaCheckCmd: null,
      models: [{ id: 'claude-sonnet-4-6', effort: 'medium', intents: ['coding'] }],
    },
    {
      name: 'antigravity',
      cli: 'ag',
      checkAvailable: 'true',
      quotaCheckCmd: null,
      models: [{ id: 'antigravity-claude-sonnet-4-6', effort: 'medium', intents: ['coding'] }],
    },
  ],
}

const mockConfig = {
  intents: {},
  scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 }, cost: { weight: 1 } },
  decisionCache: { enabled: true, ttlHours: 4 },
  priority: { rules: [] },
}

describe('pin agent precedence', () => {
  let home: string

  beforeEach(async () => {
    // clearAllMocks drains call history, but does NOT drain the
    // mockResolvedValueOnce queue. Resetting individually + re-attaching the
    // real selectModel impl ensures each test starts with: empty call history,
    // empty once-queue, and the real impl as the default behaviour.
    const realSelect = await vi.importActual<typeof import('../../src/agents/select')>(
      '../../src/agents/select',
    )
    vi.mocked(selectModel).mockReset()
    vi.mocked(selectModel).mockImplementation(realSelect.selectModel)
    vi.mocked(loadRegistry).mockReset()
    vi.mocked(getFreshDecision).mockReset()
    vi.mocked(putDecision).mockReset()
    const realCache = await vi.importActual<typeof import('../../src/agents/decision-cache')>(
      '../../src/agents/decision-cache',
    )
    vi.mocked(getFreshDecision).mockImplementation(realCache.getFreshDecision)
    vi.mocked(putDecision).mockImplementation(realCache.putDecision)

    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-pin-'))
    process.env.CHANAKYA_HOME = home
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry as any)
  })

  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  // -------------------------------------------------------------------------
  // F1: baseline (auto + no pin) returns deterministic scorer pick;
  //     pin override (--agent claude-code) returns claude-code WITHOUT
  //     consulting the scorer.
  // -------------------------------------------------------------------------
  describe('F1: baseline vs pin override', () => {
    it('baseline: --agent auto runs selectModel and returns its (mocked) pick', async () => {
      // Pre-mock the scorer to return gemini (deterministic baseline pick).
      vi.mocked(selectModel).mockResolvedValueOnce({
        agent: 'gemini',
        model: 'gemini-3.1-flash-lite-preview',
        reason: 'deterministic-fallback',
        source: 'deterministic-fallback',
      })

      const result = await selectAgent('auto', undefined, {
        intent: 'implement feature',
        effort: 'high',
        config: mockConfig,
        benchProvider: mockBenchProvider,
      })

      // Deterministic assertion: scorer mock returned gemini, so result is gemini.
      expect(result.name).toBe('gemini')
      expect(result.model).toBe('gemini-3.1-flash-lite-preview')
      expect(selectModel).toHaveBeenCalledTimes(1)
    })

    it('pin override: --agent=claude-code returns claude-code WITHOUT calling selectModel', async () => {
      // No selectModel mock setup — pin should short-circuit before selectModel
      // is reached. Queueing a mockResolvedValueOnce here would leak into the
      // next test (clearAllMocks does NOT drain the once queue).
      const result = await selectAgent('claude-code', undefined, {
        intent: 'implement feature',
        effort: 'high',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        isPinned: true,
      })

      // Pin honored: claude-code returned, default model filled from catalog.
      expect(result.name).toBe('claude-code')
      expect(result.model).toBe('claude-sonnet-4-6')
      // selectModel must NOT have run — pin short-circuits the scorer.
      expect(selectModel).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // F2: cascade-on-failure. Attempt 1 pins claude-code (honored).
  //     Attempt 2: caller pushes claude-code into excludeAgents (because the
  //     adapter failed). selectAgent must NOT pin claude-code again — it must
  //     fall through to selectModel, passing isPinned=true (so cache is
  //     skipped) and the cascade picks a DIFFERENT agent.
  // -------------------------------------------------------------------------
  describe('F2: cascade on failure picks a different agent', () => {
    it('attempt 1 honors pin; attempt 2 (pin in excludeAgents) returns DIFFERENT agent', async () => {
      // Attempt 1 — pin honored, selectModel never called.
      const call1 = await selectAgent('claude-code', undefined, {
        intent: 'test',
        effort: 'high',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        isPinned: true,
        excludeAgents: [],
      })
      expect(call1.name).toBe('claude-code')
      expect(selectModel).not.toHaveBeenCalled()

      // Attempt 2 — claude-code now in excludeAgents (the adapter failed on
      // attempt 1). Pin must NOT be re-honored; cascade must run. Mock
      // selectModel to deterministically return antigravity for this call.
      vi.mocked(selectModel).mockResolvedValueOnce({
        agent: 'antigravity',
        model: 'antigravity-claude-sonnet-4-6',
        reason: 'deterministic-fallback',
        source: 'deterministic-fallback',
      })

      const call2 = await selectAgent('claude-code', undefined, {
        intent: 'test',
        effort: 'high',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        isPinned: true,
        excludeAgents: ['claude-code'],
      })

      // CRITICAL: cascade returned a DIFFERENT agent, not the failed pin.
      // This is what fixes the BROKEN behavior where pin retried 3x against
      // the same broken adapter.
      expect(call2.name).toBe('antigravity')
      expect(call2.name).not.toBe('claude-code')

      // selectModel ran exactly once (on attempt 2).
      expect(selectModel).toHaveBeenCalledTimes(1)

      // Verify isPinned=true was forwarded (so cache is skipped) and the
      // pre-filtered agent list excludes claude-code.
      const callArgs = vi.mocked(selectModel).mock.calls[0]
      const opts = callArgs[1]
      expect(opts.isPinned).toBe(true)
      expect(opts.agents?.map((a: any) => a.name)).not.toContain('claude-code')
      expect(opts.agents?.map((a: any) => a.name)).toContain('antigravity')
    })
  })

  // -------------------------------------------------------------------------
  // F3: cache-skip path. These tests run the REAL selectModel (no mock
  //     override) so the `!opts.isPinned` guards at select.ts cache-read
  //     (line ~153) and cache-write (line ~185) are actually exercised.
  //
  //     getFreshDecision and putDecision are vi.fn() spies wrapping the real
  //     impl, so we can assert call patterns AND see real behavior.
  // -------------------------------------------------------------------------
  describe('F3: cache skip when pinned (exercises real selectModel cache guards)', () => {
    it('pinned attempt-1 dispatch never reaches selectModel — cache fully bypassed', async () => {
      const result = await selectAgent('claude-code', undefined, {
        intent: 'coding',
        effort: 'medium',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        isPinned: true,
      })

      expect(result.name).toBe('claude-code')
      // selectModel was bypassed entirely → cache helpers were never called.
      expect(selectModel).not.toHaveBeenCalled()
      expect(getFreshDecision).not.toHaveBeenCalled()
      expect(putDecision).not.toHaveBeenCalled()
    })

    it('pinned cascade (attempt 2): real selectModel runs but skips both cache READ and cache WRITE', async () => {
      const result = await selectAgent('claude-code', undefined, {
        intent: 'coding',
        effort: 'medium',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        isPinned: true,
        excludeAgents: ['claude-code'],  // forces cascade through real selectModel
      })

      // Cascade returned a fallback agent (one of the non-excluded ones).
      expect(result.name).not.toBe('claude-code')
      expect(['gemini', 'antigravity']).toContain(result.name)

      // selectModel ran (cascade fired) with isPinned=true so its
      // `!opts.isPinned` guards activate.
      expect(selectModel).toHaveBeenCalledTimes(1)
      const opts = vi.mocked(selectModel).mock.calls[0][1]
      expect(opts.isPinned).toBe(true)

      // The load-bearing cache assertions:
      //  - getFreshDecision NOT called (cache read skipped at select.ts:153)
      //  - putDecision NOT called      (cache write skipped at select.ts:185)
      expect(getFreshDecision).not.toHaveBeenCalled()
      expect(putDecision).not.toHaveBeenCalled()
    })

    it('unpinned dispatch: real selectModel runs AND uses the cache (read + write)', async () => {
      // Sanity counter-test: when there's no pin, both cache helpers MUST run.
      // This locks the negative space — proves the previous F3 assertion is
      // not a tautology (the spies aren't permanently silent).
      const result = await selectAgent('auto', undefined, {
        intent: 'coding',
        effort: 'medium',
        config: mockConfig,
        benchProvider: mockBenchProvider,
        // No isPinned → selectModel's cache logic engages.
      })

      expect(result.name).toBeDefined()
      expect(selectModel).toHaveBeenCalledTimes(1)
      // Both cache helpers ran (read miss → write fallback).
      expect(getFreshDecision).toHaveBeenCalledTimes(1)
      expect(putDecision).toHaveBeenCalledTimes(1)
    })
  })
})
