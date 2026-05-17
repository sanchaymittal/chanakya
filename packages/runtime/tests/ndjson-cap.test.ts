import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { ndjsonReader, NdjsonParseError } from '../../../src/transport/ndjson-framing.js'

describe('ndjson buffer line-length cap (T2-5)', () => {
  it('yields NdjsonParseError for 5 MiB input with no newline — no hang, no OOM', async () => {
    const src = new PassThrough()
    const results: unknown[] = []
    const readAll = (async () => {
      for await (const v of ndjsonReader(src)) {
        results.push(v)
      }
    })()
    // Write a 5 MiB string with no newline
    src.write('x'.repeat(5_000_000))
    src.end()
    await readAll
    expect(results).toHaveLength(1)
    expect(results[0]).toBeInstanceOf(NdjsonParseError)
    // raw is truncated to first 128 chars + '...'
    expect((results[0] as NdjsonParseError).raw).toMatch(/^x{128}\.\.\./)
  })

  it('continues reading valid lines after a too-long line', async () => {
    const src = new PassThrough()
    const results: unknown[] = []
    const readAll = (async () => {
      for await (const v of ndjsonReader(src)) {
        results.push(v)
      }
    })()
    // First: 5 MiB no-newline (exceeds cap), then a valid line
    src.write('y'.repeat(5_000_000))
    src.write('\n{"ok":true}\n')
    src.end()
    await readAll
    // First result is the parse error, second is the valid JSON
    expect(results[0]).toBeInstanceOf(NdjsonParseError)
    expect(results[1]).toEqual({ ok: true })
  })

  it('rejects a single oversize line delivered in one chunk (drain-loop cap)', async () => {
    // R3-3 regression: a 5 MiB line WITH trailing newline arriving in one chunk
    // bypasses the buffer-level cap (which only fires when no newline exists).
    // The drain loop must enforce the per-line cap before slicing/parsing.
    const src = new PassThrough()
    const results: unknown[] = []
    const readAll = (async () => {
      for await (const v of ndjsonReader(src)) {
        results.push(v)
      }
    })()
    src.write('z'.repeat(5_000_000) + '\n{"ok":true}\n')
    src.end()
    await readAll
    expect(results).toHaveLength(2)
    expect(results[0]).toBeInstanceOf(NdjsonParseError)
    expect((results[0] as NdjsonParseError).raw).toMatch(/^z{128}\.\.\./)
    expect(results[1]).toEqual({ ok: true })
  })
})
