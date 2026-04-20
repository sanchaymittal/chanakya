import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadBenchCache, saveBenchCache, isFresh } from '../../src/bench/cache'
import type { BenchRecord } from '../../src/bench/types'

describe('bench cache', () => {
  const homePromise = fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-cache-'))
  let dir: string
  beforeEach(async () => {
    dir = await homePromise
    process.env.CHANAKYA_HOME = dir
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(dir, { recursive: true, force: true })
  })

  const rec: BenchRecord = {
    alias: 'm1',
    scores: { b: 0.5 },
    categoryScores: { coding: 0.5 },
    fetchedAt: new Date().toISOString(),
    meta: {},
  }

  it('load returns {} when missing', async () => {
    const c = await loadBenchCache()
    expect(c).toEqual({})
  })
  it('save then load round-trips', async () => {
    await saveBenchCache({ m1: rec })
    expect(await loadBenchCache()).toEqual({ m1: rec })
  })
  it('isFresh true within TTL', () => {
    expect(isFresh(rec, 24)).toBe(true)
  })
  it('isFresh false after TTL', () => {
    const old = { ...rec, fetchedAt: new Date(Date.now() - 8 * 86400_000).toISOString() }
    expect(isFresh(old, 7 * 24)).toBe(false)
  })
})
