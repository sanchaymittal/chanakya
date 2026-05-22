import { describe, expect, it } from 'vitest'
import { slashSuggestions } from '../../../src/tui/slash/commands.js'

describe('slashSuggestions', () => {
  it('returns all commands for bare slash input', () => {
    const suggestions = slashSuggestions('/')
    expect(suggestions.map((command) => command.name)).toContain('adapter')
    expect(suggestions.map((command) => command.name)).toContain('cockpit')
    expect(suggestions.map((command) => command.name)).toContain('quit')
  })

  it('filters by prefix and alias', () => {
    expect(slashSuggestions('/a').map((command) => command.name)).toEqual(['adapter'])
    expect(slashSuggestions('/m').map((command) => command.name)).toEqual(['model'])
  })

  it('returns no suggestions for non-slash input', () => {
    expect(slashSuggestions('hello')).toEqual([])
  })
})
