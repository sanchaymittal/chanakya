import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'
import * as childProcess from 'child_process'

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  rename: vi.fn(),
  unlink: vi.fn(async () => {}),
}))
vi.mock('child_process')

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

describe('saveQuotaCache', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('writes cache atomically via tmp file then rename to ~/.chanakya/quota-cache.json', async () => {
    vi.mocked(fs.mkdir).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.rename).mockResolvedValueOnce(undefined as any)

    const { saveQuotaCache } = await import('../../src/agents/quota')
    const cache = {
      gemini: { exhausted: false, checkedAt: '2026-04-17T10:00:00Z', resetAt: '2026-04-18T10:00:00Z' },
    }
    await saveQuotaCache(cache)

    expect(fs.mkdir).toHaveBeenCalledWith(expect.stringContaining('.chanakya'), { recursive: true })
    // Writes to .tmp first (unique suffix: <pid>.<hex>.tmp)
    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/quota-cache\.json\.\d+\.[0-9a-f]{12}\.tmp$/),
      expect.stringContaining('"exhausted": false'),
      'utf-8'
    )
    // Then renames .tmp → final path
    expect(fs.rename).toHaveBeenCalledWith(
      expect.stringMatching(/quota-cache\.json\.\d+\.[0-9a-f]{12}\.tmp$/),
      expect.stringContaining('quota-cache.json')
    )
  })
})

describe('probeQuota', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns false when quotaCheckCmd is null', async () => {
    const { probeQuota } = await import('../../src/agents/quota')
    const agent = {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'gemini --version',
      quotaCheckCmd: null,
      models: [],
    }
    const result = await probeQuota(agent)
    expect(result).toBe(false)
  })

  it('runs quotaCheckCmd and returns true when output matches quotaErrorPattern', async () => {
    vi.mocked(childProcess.exec).mockImplementation((_cmd: any, _opts: any, cb: any) => {
      cb(null, 'quota exceeded', '')
      return {} as any
    })

    const { probeQuota } = await import('../../src/agents/quota')
    const agent = {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'gemini --version',
      quotaCheckCmd: 'gemini -p "hi" 2>&1',
      quotaErrorPattern: 'quota|TerminalQuotaError',
      models: [],
    }
    const result = await probeQuota(agent)
    expect(result).toBe(true)
    expect(childProcess.exec).toHaveBeenCalledWith(
      agent.quotaCheckCmd,
      expect.any(Object),
      expect.any(Function)
    )
  })

  it('returns {available, checkedAt} shape — available true when no quota error', async () => {
    vi.mocked(childProcess.exec).mockImplementation((_cmd: any, _opts: any, cb: any) => {
      cb(null, 'Hello, how can I help?', '')
      return {} as any
    })

    const { probeQuota } = await import('../../src/agents/quota')
    const agent = {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'gemini --version',
      quotaCheckCmd: 'gemini -p "hi" 2>&1',
      quotaErrorPattern: 'quota|TerminalQuotaError',
      models: [],
    }
    const exhausted = await probeQuota(agent)
    expect(exhausted).toBe(false)
  })
})

describe('getCachedOrProbeQuota', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns cached value without probing when cache is fresh (within TTL)', async () => {
    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
    const cache = {
      gemini: { exhausted: true, checkedAt: recent, resetAt: recent },
    }
    const agent = {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'gemini --version',
      quotaCheckCmd: 'gemini -p "hi" 2>&1',
      quotaCheckTTLHours: 6,
      models: [],
    }
    const result = await getCachedOrProbeQuota(agent, cache)
    expect(result).toBe(true)
    // exec should NOT have been called since cache is fresh
    expect(childProcess.exec).not.toHaveBeenCalled()
  })

  it('probes live and updates cache when cache entry is stale (past TTL)', async () => {
    vi.mocked(childProcess.exec).mockImplementation((_cmd: any, _opts: any, cb: any) => {
      cb(null, 'Hello, how can I help?', '')
      return {} as any
    })
    vi.mocked(fs.mkdir).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.rename).mockResolvedValueOnce(undefined as any)

    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
    const cache = {
      gemini: { exhausted: true, checkedAt: old, resetAt: old },
    }
    const agent = {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'gemini --version',
      quotaCheckCmd: 'gemini -p "hi" 2>&1',
      quotaCheckTTLHours: 6,
      models: [],
    }
    const result = await getCachedOrProbeQuota(agent, cache)
    // probe returned no quota error → not exhausted
    expect(result).toBe(false)
    // cache should have been updated via saveQuotaCache (writes .tmp then renames)
    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/quota-cache\.json\.\d+\.[0-9a-f]{12}\.tmp$/),
      expect.any(String),
      'utf-8'
    )
    expect(fs.rename).toHaveBeenCalledWith(
      expect.stringMatching(/quota-cache\.json\.\d+\.[0-9a-f]{12}\.tmp$/),
      expect.stringContaining('quota-cache.json')
    )
  })
})
