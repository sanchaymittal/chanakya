import { describe, it, expect } from 'vitest'
import { getSlashSuggestions, SLASH_SUGGESTIONS } from '../../src/slash/suggestions.js'

describe('getSlashSuggestions', () => {
  it('returns all commands when the user has typed only /', () => {
    expect(getSlashSuggestions('/')).toEqual(SLASH_SUGGESTIONS)
  })

  it('filters commands by prefix', () => {
    expect(getSlashSuggestions('/mo')).toEqual([
      expect.objectContaining({ name: 'model' }),
    ])
  })

  it('does not suggest anything for non-slash input', () => {
    expect(getSlashSuggestions('hello')).toEqual([])
  })
})
