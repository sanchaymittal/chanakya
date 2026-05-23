import { describe, it, expect, vi } from 'vitest'
import { estimateBurnCost } from '@sanchaymittal/cnk-event'

describe('burn cost estimates', () => {
  it('does not price unknown provider models with Claude fallback rates', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    const cost = estimateBurnCost('gemini-2.5-flash', {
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
