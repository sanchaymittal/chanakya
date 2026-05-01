/**
 * Tests for atomicWriteJson — behavioural suite.
 *
 * Uses a vi.mock factory to observe the internal tmp→rename call sequence and
 * verify the preservation guarantee when rename fails.
 *
 * Integration tests (real filesystem) live in atomic-write-integration.test.ts
 * to avoid the mock leaking into the real-fs assertions.
 *
 * NOTE: In ESM mode vi.spyOn on 'node:fs/promises' named exports does not
 * intercept calls from a module that imported the same binding at load time.
 * The vi.mock factory approach below is the correct pattern (see vitest docs
 * and project feedback_vitest_esm_mock.md).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---------------------------------------------------------------------------
// Shared in-memory store and call-order log
// ---------------------------------------------------------------------------
const mockMemFs = new Map<string, string>()
const mockCalls: string[] = []

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    mkdir: vi.fn(async () => undefined),
    writeFile: vi.fn(async (p: string, data: string) => {
      mockCalls.push(`writeFile:${p}`)
      mockMemFs.set(p, data)
    }),
    rename: vi.fn(async (src: string, dest: string) => {
      mockCalls.push(`rename:${src}->${dest}`)
      if (!mockMemFs.has(src)) {
        const err: any = new Error(`ENOENT: ${src}`)
        err.code = 'ENOENT'
        throw err
      }
      mockMemFs.set(dest, mockMemFs.get(src)!)
      mockMemFs.delete(src)
    }),
    unlink: vi.fn(async (p: string) => {
      mockCalls.push(`unlink:${p}`)
      mockMemFs.delete(p)
    }),
  }
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('atomicWriteJson — call-sequence and preservation', () => {
  beforeEach(() => {
    mockMemFs.clear()
    mockCalls.length = 0
    vi.resetModules()
  })

  it('calls writeFile on <path>.<pid>.<hex>.tmp then rename to <path> (F-11 — no partial-write window)', async () => {
    const { atomicWriteJson } = await import('../../src/agents/atomic-write')
    const target = '/fake/seq.json'

    await atomicWriteJson(target, { seq: true })

    // tmp path includes pid and random hex suffix
    expect(mockCalls[0]).toMatch(new RegExp(`^writeFile:${target.replace(/\//g, '\\/')}\\.\\d+\\.[0-9a-f]{12}\\.tmp$`))
    expect(mockCalls[1]).toMatch(new RegExp(`^rename:${target.replace(/\//g, '\\/')}\\.\\d+\\.[0-9a-f]{12}\\.tmp->${target.replace(/\//g, '\\/')}$`))
  })

  it('final file contains the written data after rename', async () => {
    const { atomicWriteJson } = await import('../../src/agents/atomic-write')
    const target = '/fake/out.json'

    await atomicWriteJson(target, { hello: 'world' })

    expect(mockMemFs.has(target)).toBe(true)
    expect(mockMemFs.has(`${target}.tmp`)).toBe(false)
    expect(JSON.parse(mockMemFs.get(target)!)).toEqual({ hello: 'world' })
  })

  it('preserves the original file when rename throws (F-11 — atomicity guarantee)', async () => {
    const { rename } = await import('fs/promises')
    const { atomicWriteJson } = await import('../../src/agents/atomic-write')
    const target = '/fake/cache.json'
    const original = JSON.stringify({ version: 1 }, null, 2)
    // Pre-seed the "existing" file
    mockMemFs.set(target, original)

    // Make rename throw for this one call
    vi.mocked(rename).mockRejectedValueOnce(new Error('simulated rename failure') as any)

    await expect(atomicWriteJson(target, { version: 2 })).rejects.toThrow(
      'simulated rename failure'
    )

    // Original file must still be intact — partial new data is only in .tmp
    expect(mockMemFs.get(target)).toBe(original)
  })

  it('concurrent writers', async () => {
    const { atomicWriteJson } = await import('../../src/agents/atomic-write')
    const target = '/fake/concurrent.json'

    // Spawn 10 parallel writes to the same path
    const payloads = Array.from({ length: 10 }, (_, i) => ({ id: i }))
    const results = await Promise.allSettled(
      payloads.map((p) => atomicWriteJson(target, p))
    )

    // None should throw
    for (const r of results) {
      expect(r.status).toBe('fulfilled')
    }

    // Final file content matches one of the inputs (last-writer-wins)
    expect(mockMemFs.has(target)).toBe(true)
    const final = JSON.parse(mockMemFs.get(target)!)
    expect(payloads.some((p) => p.id === final.id)).toBe(true)

    // No stray .tmp files remain
    const tmpKeys = [...mockMemFs.keys()].filter((k) => k.includes('.tmp'))
    expect(tmpKeys).toHaveLength(0)
  })
})
