import { describe, it, expect } from 'vitest'
import { canonicalize } from '../../../src/event-protocol/hmac.js'

describe('canonicalize undefined handling (ultrareview merged_bug_011)', () => {
  it('drops undefined object keys like JSON.stringify', () => {
    expect(canonicalize({ a: 1, b: undefined, c: 2 })).toBe('{"a":1,"c":2}')
  })

  it('matches JSON.stringify on object with only undefined value', () => {
    expect(canonicalize({ x: undefined })).toBe(JSON.stringify({ x: undefined })) // '{}'
  })

  it('coerces undefined array elements to null like JSON.stringify', () => {
    expect(canonicalize([1, undefined, 3])).toBe('[1,null,3]')
  })
})
