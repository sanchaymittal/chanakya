import { describe, it, expect } from 'vitest'
import { RollingBuffer } from '../../src/runtime/rolling-buffer'

describe('RollingBuffer', () => {
  it('retains all data when under cap', () => {
    const buf = new RollingBuffer(1024 * 1024)
    const data = Buffer.from('hello world')
    buf.push(data)
    expect(buf.concat().toString()).toBe('hello world')
    expect(buf.length).toBe(data.length)
  })

  it('caps memory at ~1 MB regardless of total stdout volume (5 MB pushed)', () => {
    const ONE_MB = 1024 * 1024
    const buf = new RollingBuffer(ONE_MB)

    // Push 5 MB total in 100 KB chunks
    const CHUNK_SIZE = 100 * 1024
    const TOTAL_PUSH = 5 * ONE_MB
    const iterations = TOTAL_PUSH / CHUNK_SIZE

    for (let i = 0; i < iterations; i++) {
      buf.push(Buffer.alloc(CHUNK_SIZE, i % 256))
    }

    // Retained bytes should never exceed 1 MB + one chunk (the last push that triggered trim).
    // In practice it equals exactly the last chunk(s) that fill up to 1 MB.
    expect(buf.length).toBeLessThanOrEqual(ONE_MB + CHUNK_SIZE)
    // And should be non-zero (we pushed data)
    expect(buf.length).toBeGreaterThan(0)
    // 5% tolerance: allow up to 1.05 MB
    expect(buf.length).toBeLessThanOrEqual(Math.floor(ONE_MB * 1.05))
  })

  it('concat returns correct bytes after rollover', () => {
    const ONE_MB = 1024 * 1024
    const buf = new RollingBuffer(ONE_MB)

    // Push 3 chunks that total > 1 MB
    const big = Buffer.alloc(600 * 1024, 0xaa)
    const small = Buffer.alloc(600 * 1024, 0xbb)
    const last = Buffer.alloc(100 * 1024, 0xcc)
    buf.push(big)   // 600 KB — fits
    buf.push(small) // +600 KB = 1200 KB → evicts `big`
    buf.push(last)  // +100 KB = 700 KB — fits

    const out = buf.concat()
    // big should have been evicted
    expect(out.length).toBe(small.length + last.length)
    // First byte should be from `small`
    expect(out[0]).toBe(0xbb)
  })

  it('starts empty', () => {
    const buf = new RollingBuffer()
    expect(buf.length).toBe(0)
    expect(buf.concat().length).toBe(0)
  })

  it('multiple sequential pushes stay within cap', () => {
    // Push many small chunks; retained size must never exceed cap + one chunk
    const ONE_KB = 1024
    const buf = new RollingBuffer(ONE_KB * 4) // 4 KB cap

    for (let i = 0; i < 20; i++) {
      buf.push(Buffer.alloc(ONE_KB, i % 256))
    }

    // Should not exceed cap by more than one chunk
    expect(buf.length).toBeLessThanOrEqual(ONE_KB * 5)
    expect(buf.length).toBeGreaterThan(0)
  })
})
