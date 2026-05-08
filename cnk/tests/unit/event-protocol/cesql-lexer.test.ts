import { describe, it, expect } from 'vitest'
import { lex } from '../../../src/event-protocol/cesql/lexer.js'

describe('cesql lexer', () => {
  it('lexes identifiers, strings, numbers, operators', () => {
    const toks = lex("data.terminal = 'done' AND data.wallMs > 60000")
    expect(toks.map(t => t.kind)).toEqual([
      'ident', 'eq', 'string', 'and', 'ident', 'gt', 'number', 'eof'
    ])
  })

  it('lexes IN list', () => {
    const toks = lex("data.phase IN ('tool.start','tool.end')")
    expect(toks.map(t => t.kind)).toEqual([
      'ident', 'in', 'lparen', 'string', 'comma', 'string', 'rparen', 'eof'
    ])
  })

  it('lexes parens, NOT, OR, LIKE, EXISTS, <>, <=, >=', () => {
    const toks = lex("(NOT a = 1) OR b LIKE 'x%' OR EXISTS c.d OR e <> 1 AND f <= 2 AND g >= 3")
    const kinds = toks.map(t => t.kind)
    expect(kinds).toContain('lparen')
    expect(kinds).toContain('not')
    expect(kinds).toContain('or')
    expect(kinds).toContain('like')
    expect(kinds).toContain('exists')
    expect(kinds).toContain('ne')
    expect(kinds).toContain('le')
    expect(kinds).toContain('ge')
  })

  it('keywords are case-insensitive (AND, and, And)', () => {
    const a = lex('a And b')
    const b = lex('a AND b')
    expect(a[1]!.kind).toBe('and')
    expect(b[1]!.kind).toBe('and')
  })

  it('strings support single-quote escape via doubled quote', () => {
    const toks = lex("'it''s ok'")
    expect(toks[0]!.kind).toBe('string')
    expect(toks[0]!.value).toBe("it's ok")
  })

  it('throws on unterminated string', () => {
    expect(() => lex("'oops")).toThrow(/unterminated/i)
  })

  it('throws on unknown character', () => {
    expect(() => lex('a $ b')).toThrow(/unexpected/i)
  })
})
