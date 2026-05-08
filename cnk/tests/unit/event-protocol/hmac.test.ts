import { describe, it, expect } from 'vitest'
import { genSigningKey, canonicalize, zeroBuf } from '../../../src/event-protocol/hmac.js'
import { signEnvelope, verifyEnvelope } from '../../../src/event-protocol/hmac.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

describe('hmac primitives', () => {
  it('genSigningKey returns 48 random bytes', () => {
    const k1 = genSigningKey()
    const k2 = genSigningKey()
    expect(k1.length).toBe(48)
    expect(k2.length).toBe(48)
    expect(k1.equals(k2)).toBe(false)
  })

  it('canonicalize sorts keys lexicographically at every level', () => {
    const a = canonicalize({ b: 1, a: { d: 2, c: 3 } })
    const b = canonicalize({ a: { c: 3, d: 2 }, b: 1 })
    expect(a).toBe(b)
    expect(a).toBe('{"a":{"c":3,"d":2},"b":1}')
  })

  it('canonicalize handles arrays in order', () => {
    expect(canonicalize([3, 1, 2])).toBe('[3,1,2]')
  })

  it('canonicalize handles null + primitives', () => {
    expect(canonicalize(null)).toBe('null')
    expect(canonicalize('x')).toBe('"x"')
    expect(canonicalize(42)).toBe('42')
    expect(canonicalize(true)).toBe('true')
  })

  it('zeroBuf overwrites in place', () => {
    const b = Buffer.from([1, 2, 3, 4])
    zeroBuf(b)
    expect(b.equals(Buffer.alloc(4))).toBe(true)
  })
})

const env: CEEnvelope = {
  specversion: '1.0', id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
  time: '2026-05-08T00:00:00.000Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
  sequence: '1', data: { terminal: 'done', summary: 'x' },
}

describe('signEnvelope / verifyEnvelope', () => {
  it('produces signature, nonce, timestamp; round-trips via verify with same key', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    expect(sig.signature.startsWith('sha256=')).toBe(true)
    expect(sig.nonce).toMatch(/^[0-9A-Z]{26}$/)
    const ok = verifyEnvelope([key], sig.signature, sig.nonce, sig.timestamp, env)
    expect(ok.ok).toBe(true)
  })

  it('verify fails with wrong key', async () => {
    const k1 = Buffer.from('a'.repeat(48))
    const k2 = Buffer.from('b'.repeat(48))
    const sig = await signEnvelope(k1, env)
    const r = verifyEnvelope([k2], sig.signature, sig.nonce, sig.timestamp, env)
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('shape')
    expect(r.reason).toBe('bad_signature')
  })

  it('verify fails on tampered body', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    const tampered = { ...env, data: { ...env.data, summary: 'tampered' } }
    const r = verifyEnvelope([key], sig.signature, sig.nonce, sig.timestamp, tampered)
    expect(r.ok).toBe(false)
  })

  it('verify fails on stale timestamp', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    const stale = '2000-01-01T00:00:00.000Z'
    const r = verifyEnvelope([key], sig.signature, sig.nonce, stale, env)
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('shape')
    expect(r.reason).toBe('timestamp_outside_window')
  })

  it('rotation grace: verify accepts either current or prev key', async () => {
    const cur = Buffer.from('a'.repeat(48))
    const prev = Buffer.from('b'.repeat(48))
    const sig = await signEnvelope(prev, env)
    const r = verifyEnvelope([cur, prev], sig.signature, sig.nonce, sig.timestamp, env)
    expect(r.ok).toBe(true)
  })
})
