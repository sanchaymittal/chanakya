import { describe, it, expect } from 'vitest'
import { Readable } from 'node:stream'
import { ndjsonReader, ndjsonWriter, NdjsonParseError } from '../src/transport/ndjson-framing.js'

describe('ndjson framing', () => {
  it('reads one JSON value per line', async () => {
    const src = Readable.from(['{"a":1}\n{"b":2}\n', '{"c":3}\n'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }])
  })

  it('handles partial frames split across chunks', async () => {
    const src = Readable.from(['{"a":', '1}\n{"b":2}', '\n'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('yields NdjsonParseError on invalid JSON (no throw, stream continues)', async () => {
    const src = Readable.from(['not-json\n{"after":1}\n'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toHaveLength(2)
    expect(out[0]).toBeInstanceOf(NdjsonParseError)
    expect((out[0] as NdjsonParseError).raw).toBe('not-json')
    expect(out[1]).toEqual({ after: 1 })
  })

  it('drops trailing unterminated buffer (incomplete frame)', async () => {
    const src = Readable.from(['{"a":1}\n{"b"'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toEqual([{ a: 1 }])
  })

  it('writes one JSON value per line', () => {
    const chunks: string[] = []
    const w = ndjsonWriter((c) => chunks.push(c.toString('utf8')))
    w({ a: 1 })
    w({ b: 2 })
    expect(chunks.join('')).toBe('{"a":1}\n{"b":2}\n')
  })
})
