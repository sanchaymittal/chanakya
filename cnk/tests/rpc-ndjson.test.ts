import { describe, it, expect } from 'vitest'
import { Readable } from 'node:stream'
import { ndjsonReader, ndjsonWriter } from '../src/rpc/ndjson-framing.js'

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

  it('throws on invalid JSON', async () => {
    const src = Readable.from(['not-json\n'])
    await expect(async () => { for await (const _ of ndjsonReader(src)) {} }).rejects.toThrow(/JSON/)
  })

  it('writes one JSON value per line', () => {
    const chunks: string[] = []
    const w = ndjsonWriter((c) => chunks.push(c.toString('utf8')))
    w({ a: 1 })
    w({ b: 2 })
    expect(chunks.join('')).toBe('{"a":1}\n{"b":2}\n')
  })
})
