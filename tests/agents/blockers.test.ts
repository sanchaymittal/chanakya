import { describe, it, expect } from 'vitest'
import { BlockerError, type BlockerCode } from '../../src/agents/blockers'

describe('BlockerError', () => {
  it('carries a code + formatted message', () => {
    const e = new BlockerError('no-agents-available', { configured: 3, available: 0 })
    expect(e.code).toBe('no-agents-available')
    expect(e.message).toMatch(/blocker:/)
  })
  it('has a known set of codes', () => {
    const codes: BlockerCode[] = [
      'config-missing', 'api-key-missing', 'no-agents-available',
      'all-quota-exhausted', 'expert-and-deterministic-both-fail',
      'no-scoring-signal', 'unknown-intent',
    ]
    for (const c of codes) expect(new BlockerError(c, {}).code).toBe(c)
  })
})
