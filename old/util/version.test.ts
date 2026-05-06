import { describe, it, expect } from 'vitest'
import { getVersion } from './version'

describe('getVersion', () => {
  it('returns the version from package.json', () => {
    const result = getVersion()
    expect(result).toMatch(/^\d+\.\d+\.\d+/)
    expect(result).not.toBe('1.0.0')
  })

  it('returns a non-empty string', () => {
    const result = getVersion()
    expect(typeof result).toBe('string')
    expect(result.length).toBeGreaterThan(0)
  })
})
