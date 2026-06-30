import { describe, expect, it } from 'vitest'
import { deriveBilling } from '../../src/bench/billing.js'

describe('deriveBilling', () => {
  it('uses subscription when claude-code has subscription auth', () => {
    expect(deriveBilling({
      adapter: 'claude-code',
      signals: { hasSubscriptionAuth: true, hasApiKey: false },
    })).toBe('subscription')
  })

  it('uses api when claude-code only has an api key', () => {
    expect(deriveBilling({
      adapter: 'claude-code',
      signals: { hasSubscriptionAuth: false, hasApiKey: true },
    })).toBe('api')
  })

  it('uses unknown when no billing signal is present', () => {
    expect(deriveBilling({
      adapter: 'mock',
      signals: { hasSubscriptionAuth: false, hasApiKey: false },
    })).toBe('unknown')
  })

  it('always treats antigravity as subscription', () => {
    expect(deriveBilling({
      adapter: 'antigravity',
      signals: { hasSubscriptionAuth: false, hasApiKey: false },
    })).toBe('subscription')
  })

  it('prefers subscription when both signals are present', () => {
    expect(deriveBilling({
      adapter: 'codex',
      signals: { hasSubscriptionAuth: true, hasApiKey: true },
    })).toBe('subscription')
  })
})
