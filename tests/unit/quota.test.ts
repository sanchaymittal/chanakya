import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'

vi.mock('fs/promises')

describe('loadQuotaCache', () => {
  it('returns empty object when cache file missing', async () => {
    vi.mocked(fs.readFile).mockRejectedValueOnce({ code: 'ENOENT' })
    const { loadQuotaCache } = await import('../../src/agents/quota')
    const cache = await loadQuotaCache()
    expect(cache).toEqual({})
  })

  it('returns parsed cache when file exists', async () => {
    const data = {
      gemini: { exhausted: false, checkedAt: '2026-04-17T10:00:00Z', resetAt: '2026-04-18T10:00:00Z' },
    }
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(data) as any)
    const { loadQuotaCache } = await import('../../src/agents/quota')
    const cache = await loadQuotaCache()
    expect(cache.gemini.exhausted).toBe(false)
  })
})

describe('isCacheExpired', () => {
  it('returns true when checkedAt is older than TTL hours', async () => {
    const { isCacheExpired } = await import('../../src/agents/quota')
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
    expect(isCacheExpired({ exhausted: false, checkedAt: old, resetAt: old }, 6)).toBe(true)
  })

  it('returns false when checkedAt is within TTL', async () => {
    const { isCacheExpired } = await import('../../src/agents/quota')
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
    expect(isCacheExpired({ exhausted: false, checkedAt: recent, resetAt: recent }, 6)).toBe(false)
  })
})

describe('parseQuotaExhausted', () => {
  it('returns true when stdout matches error pattern', async () => {
    const { parseQuotaExhausted } = await import('../../src/agents/quota')
    expect(parseQuotaExhausted('Error: TerminalQuotaError exceeded', 'quota|TerminalQuotaError')).toBe(true)
  })

  it('returns false when stdout has no match', async () => {
    const { parseQuotaExhausted } = await import('../../src/agents/quota')
    expect(parseQuotaExhausted('Hello, how can I help?', 'quota|TerminalQuotaError')).toBe(false)
  })
})
