import { describe, it, expect } from 'vitest'
import { getVersion } from './version'

describe('getVersion', () => {
  it('returns the version from package.json', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { version } = require('../../package.json')
    const result = getVersion()
    expect(result).toBe(version)
  })

  it('returns a non-empty string', () => {
    const result = getVersion()
    expect(typeof result).toBe('string')
    expect(result.length).toBeGreaterThan(0)
  })
})
