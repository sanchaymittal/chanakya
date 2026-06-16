import { describe, it, expect, vi } from 'vitest'
import { buildBurnSummary, estimateBurnCost } from '@sanchaymittal/cnk-event'

describe('burn cost estimates', () => {
  it('does not price a truly unknown provider model with Claude fallback rates', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    const cost = estimateBurnCost('some-unlisted-model-id', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheCreate5m: 1_000_000,
      cacheCreate1h: 1_000_000,
    })

    expect(cost).toEqual({
      input: 0,
      output: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
      cacheRead: 0,
      total: 0,
    })
    expect(stderr).not.toHaveBeenCalled()
    stderr.mockRestore()
  })

  it('prices gemini models for cross-adapter normalized comparison even on the free-oauth tier', () => {
    const cost = estimateBurnCost('gemini-2.5-flash', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
    })

    expect(cost.total).toBeGreaterThan(0)
  })

  it('keeps catalog pricing for known Claude models', () => {
    const cost = estimateBurnCost('claude-sonnet-4-6', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
    })

    expect(cost.total).toBe(18)
  })
})

describe('buildBurnSummary actual vs normalized cost', () => {
  const tokenUsage = {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadTokens: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
  }

  it('free-tier adapter (gemini): costActual stays 0, costNormalized > 0', () => {
    const burn = buildBurnSummary({
      adapter: 'gemini',
      model: 'gemini-2.5-flash',
      wallMs: 100,
      tokenUsage,
      costActualIsFree: true,
    })

    expect(burn.costActual.total).toBe(0)
    expect(burn.costActualEstimated).toBe(false)
    expect(burn.costNormalized.total).toBeGreaterThan(0)
  })

  it('paid adapter with no real-cost signal (codex): costActual is imputed from costNormalized and flagged', () => {
    const burn = buildBurnSummary({
      adapter: 'codex',
      model: 'gpt-5.5',
      wallMs: 100,
      tokenUsage,
    })

    expect(burn.costNormalized.total).toBeGreaterThan(0)
    expect(burn.costActual.total).toBe(burn.costNormalized.total)
    expect(burn.costActualEstimated).toBe(true)
  })

  it('adapter with a real reported cost: costActual reflects it, not flagged, independent of costNormalized', () => {
    const burn = buildBurnSummary({
      adapter: 'claude-code',
      model: 'claude-sonnet-4-6',
      wallMs: 100,
      tokenUsage,
      costActual: { input: 0, output: 0, cacheCreate5m: 0, cacheCreate1h: 0, cacheRead: 0, total: 0.0066181 },
    })

    expect(burn.costActual.total).toBe(0.0066181)
    expect(burn.costActualEstimated).toBe(false)
    expect(burn.costNormalized.total).toBeGreaterThan(0)
  })
})
