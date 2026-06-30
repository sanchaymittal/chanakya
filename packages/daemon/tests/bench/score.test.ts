import { describe, expect, it } from 'vitest'
import { aggregateRoutingTable, costProxy, scoreRow } from '../../src/bench/score.js'
import type { BenchRow } from '../../src/bench/types.js'

function row(over: Partial<BenchRow> = {}): BenchRow {
  return {
    taskId: 'task-1',
    class: 'edit-localized',
    adapter: 'codex',
    model: 'model',
    effort: 'low',
    solved: true,
    ceiling: 0.85,
    burn: {
      wallMs: 60_000,
      costActualUsd: 0.02,
      costNormalizedUsd: 0.03,
      ...over.burn,
    },
    billing: 'api',
    issue: null,
    ...over,
  }
}

describe('bench scoring', () => {
  it('uses elapsed minutes as the cost proxy for subscription billing', () => {
    expect(costProxy(row({
      billing: 'subscription',
      burn: { wallMs: 30_000, costActualUsd: 999, costNormalizedUsd: 999 },
    }))).toBe(0.5)
  })

  it('uses actual dollars as the cost proxy for api billing', () => {
    expect(costProxy(row({
      billing: 'api',
      burn: { wallMs: 30_000, costActualUsd: 0.125, costNormalizedUsd: 9.99 },
    }))).toBe(0.125)
  })

  it('scores unsolved rows as zero regardless of cost', () => {
    expect(scoreRow(row({
      solved: false,
      burn: { wallMs: 1, costActualUsd: 0, costNormalizedUsd: 0 },
    }))).toBe(0)
  })

  it('scores cheaper solved rows higher', () => {
    const cheap = scoreRow(row({ burn: { wallMs: 10_000, costActualUsd: 0.01, costNormalizedUsd: 0.05 } }))
    const expensive = scoreRow(row({ burn: { wallMs: 10_000, costActualUsd: 0.05, costNormalizedUsd: 0.01 } }))
    expect(cheap).toBeGreaterThan(expensive)
  })

  it('aggregates cells and ranks by solve rate, cost proxy, then ceiling', () => {
    const now = new Date('2026-06-27T00:00:00.000Z')
    const table = aggregateRoutingTable([
      row({
        adapter: 'antigravity',
        effort: 'low',
        billing: 'subscription',
        burn: { wallMs: 20_000, costActualUsd: 0, costNormalizedUsd: 0 },
        ceiling: 0.45,
      }),
      row({
        adapter: 'antigravity',
        effort: 'low',
        billing: 'subscription',
        burn: { wallMs: 40_000, costActualUsd: 0, costNormalizedUsd: 0 },
        ceiling: 0.45,
      }),
      row({
        adapter: 'codex',
        effort: 'low',
        billing: 'subscription',
        burn: { wallMs: 30_000, costActualUsd: 0, costNormalizedUsd: 0 },
        ceiling: 0.85,
      }),
      row({
        adapter: 'codex',
        effort: 'low',
        billing: 'subscription',
        burn: { wallMs: 60_000, costActualUsd: 0, costNormalizedUsd: 0 },
        ceiling: 0.85,
      }),
      row({
        adapter: 'gemini',
        effort: 'high',
        billing: 'api',
        burn: { wallMs: 1_000, costActualUsd: 0.01, costNormalizedUsd: 0.01 },
        ceiling: 0.4,
      }),
      row({
        adapter: 'codex',
        effort: 'high',
        billing: 'api',
        burn: { wallMs: 1_000, costActualUsd: 0.01, costNormalizedUsd: 0.01 },
        ceiling: 0.85,
      }),
      row({
        adapter: 'claude-code',
        effort: 'high',
        billing: 'api',
        solved: true,
        burn: { wallMs: 100, costActualUsd: 0.001, costNormalizedUsd: 0.001 },
        ceiling: 0.95,
      }),
      row({
        adapter: 'claude-code',
        effort: 'high',
        billing: 'api',
        solved: false,
        burn: { wallMs: 900, costActualUsd: 0.001, costNormalizedUsd: 0.001 },
        ceiling: 0.95,
      }),
    ], now)

    expect(table.generatedAt).toBe('2026-06-27T00:00:00.000Z')
    expect(table.byClass['multi-file-feature']).toEqual([])

    const entries = table.byClass['edit-localized']
    expect(entries.map((entry) => `${entry.adapter}:${entry.effort}`)).toEqual([
      'codex:high',
      'gemini:high',
      'antigravity:low',
      'codex:low',
      'claude-code:high',
    ])
    expect(entries[2]).toMatchObject({
      adapter: 'antigravity',
      effort: 'low',
      solveRate: 1,
      medianWallMs: 30_000,
      ceiling: 0.45,
      billing: 'subscription',
      n: 2,
    })
    expect(entries[4]).toMatchObject({
      adapter: 'claude-code',
      effort: 'high',
      solveRate: 0.5,
      medianWallMs: 500,
      n: 2,
    })
  })
})
