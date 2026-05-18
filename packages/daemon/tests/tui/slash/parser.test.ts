import { describe, it, expect } from 'vitest'
import { parseSlash } from '../../../src/tui/slash/parser.js'

describe('parseSlash', () => {
  it('parses bare slash command', () => {
    expect(parseSlash('/help')).toEqual({ name: 'help', args: [] })
  })

  it('parses with positional args', () => {
    expect(parseSlash('/codingagent codex')).toEqual({ name: 'codingagent', args: ['codex'] })
  })

  it('parses double-quoted multi-word arg', () => {
    expect(parseSlash('/dispatch codex "implement TUI sidebar"')).toEqual({
      name: 'dispatch', args: ['codex', 'implement TUI sidebar'],
    })
  })

  it('returns null for non-slash input', () => {
    expect(parseSlash('hello world')).toBeNull()
    expect(parseSlash('')).toBeNull()
  })

  it('returns null for lone slash', () => {
    expect(parseSlash('/')).toBeNull()
  })

  it('auto-closes unmatched double-quote at end of input', () => {
    expect(parseSlash('/dispatch codex "unfinished intent')).toEqual({
      name: 'dispatch',
      args: ['codex', 'unfinished intent'],
    })
  })

  it('parses "/cancel." as cancel with selected-row sentinel', () => {
    expect(parseSlash('/cancel.')).toEqual({ name: 'cancel', args: ['.'] })
  })

  it('parses "/cancel. " (trailing space) as cancel with sentinel', () => {
    expect(parseSlash('/cancel. ')).toEqual({ name: 'cancel', args: ['.'] })
  })

  it('existing "/cancel <uuid>" is unaffected by dot-sugar logic', () => {
    expect(parseSlash('/cancel sub-abc-123')).toEqual({ name: 'cancel', args: ['sub-abc-123'] })
  })
})
