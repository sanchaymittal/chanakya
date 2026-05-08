import { describe, it, expect } from 'vitest'
import { parse } from '../../../src/event-protocol/cesql/parser.js'

describe('cesql parser', () => {
  it('parses simple equality', () => {
    const ast = parse("subject = 'abc'")
    expect(ast.kind).toBe('eq')
  })

  it('parses AND/OR with correct precedence (AND binds tighter)', () => {
    const ast = parse("a = 1 OR b = 2 AND c = 3")
    expect(ast.kind).toBe('or')
    if (ast.kind !== 'or') throw new Error('shape')
    expect(ast.right.kind).toBe('and')
  })

  it('NOT binds tighter than AND/OR but looser than comparisons', () => {
    const ast = parse("NOT a = 1 AND b = 2")
    expect(ast.kind).toBe('and')
    if (ast.kind !== 'and') throw new Error('shape')
    expect(ast.left.kind).toBe('not')
  })

  it('parses IN with list of strings', () => {
    const ast = parse("data.phase IN ('tool.start','tool.end')")
    expect(ast.kind).toBe('in')
  })

  it('parses LIKE', () => {
    const ast = parse("source LIKE 'cnk://%'")
    expect(ast.kind).toBe('like')
  })

  it('parses EXISTS on dotted path', () => {
    const ast = parse("EXISTS data.parentContext.sessionId")
    expect(ast.kind).toBe('exists')
    if (ast.kind !== 'exists') throw new Error('shape')
    expect(ast.left.kind).toBe('attr')
    if (ast.left.kind !== 'attr') throw new Error('shape')
    expect(ast.left.path).toEqual(['data', 'parentContext', 'sessionId'])
  })

  it('parens override precedence', () => {
    const ast = parse("(a = 1 OR b = 2) AND c = 3")
    expect(ast.kind).toBe('and')
    if (ast.kind !== 'and') throw new Error('shape')
    expect(ast.left.kind).toBe('or')
  })

  it('throws on trailing garbage', () => {
    expect(() => parse("a = 1 garbage")).toThrow()
  })

  it('throws on unbalanced paren', () => {
    expect(() => parse("(a = 1")).toThrow()
  })
})
