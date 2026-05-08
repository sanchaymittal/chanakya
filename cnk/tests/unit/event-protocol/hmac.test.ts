import { describe, it, expect } from 'vitest'
import { genSigningKey, canonicalize, zeroBuf } from '../../../src/event-protocol/hmac.js'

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
