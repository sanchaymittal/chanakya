import { lex, type Token } from './lexer.js'
import type { FilterAST } from '../types.js'

class Parser {
  constructor(private toks: Token[], private i = 0) {}
  peek(): Token { return this.toks[this.i]! }
  eat(): Token { return this.toks[this.i++]! }
  expect(kind: Token['kind']): Token {
    const t = this.eat()
    if (t.kind !== kind) throw new Error(`expected ${kind} at pos ${t.pos}, got ${t.kind}`)
    return t
  }

  parseExpr(): FilterAST { return this.parseOr() }

  parseOr(): FilterAST {
    let left = this.parseAnd()
    while (this.peek().kind === 'or') {
      this.eat()
      const right = this.parseAnd()
      left = { kind: 'or', left, right }
    }
    return left
  }

  parseAnd(): FilterAST {
    let left = this.parseNot()
    while (this.peek().kind === 'and') {
      this.eat()
      const right = this.parseNot()
      left = { kind: 'and', left, right }
    }
    return left
  }

  parseNot(): FilterAST {
    if (this.peek().kind === 'not') {
      this.eat()
      return { kind: 'not', expr: this.parseNot() }
    }
    return this.parseCompare()
  }

  parseCompare(): FilterAST {
    if (this.peek().kind === 'exists') {
      this.eat()
      const operand = this.parsePrimary()
      return { kind: 'exists', left: operand }
    }
    const left = this.parsePrimary()
    const t = this.peek()
    if (
      t.kind === 'eq' || t.kind === 'ne' ||
      t.kind === 'lt' || t.kind === 'le' ||
      t.kind === 'gt' || t.kind === 'ge'
    ) {
      this.eat()
      const right = this.parsePrimary()
      return { kind: t.kind, left, right }
    }
    if (t.kind === 'in') {
      this.eat()
      this.expect('lparen')
      const items: FilterAST[] = []
      items.push(this.parsePrimary())
      while (this.peek().kind === 'comma') {
        this.eat()
        items.push(this.parsePrimary())
      }
      this.expect('rparen')
      return { kind: 'in', left, right: items }
    }
    if (t.kind === 'like') {
      this.eat()
      const pat = this.expect('string')
      return { kind: 'like', left, pattern: String(pat.value) }
    }
    return left
  }

  parsePrimary(): FilterAST {
    const t = this.peek()
    if (t.kind === 'lparen') {
      this.eat()
      const inner = this.parseOr()
      this.expect('rparen')
      return inner
    }
    if (t.kind === 'string') { this.eat(); return { kind: 'lit', value: String(t.value) } }
    if (t.kind === 'number') { this.eat(); return { kind: 'lit', value: Number(t.value) } }
    if (t.kind === 'ident') {
      this.eat()
      const path = String(t.value).split('.')
      return { kind: 'attr', path }
    }
    throw new Error(`unexpected token ${t.kind} at pos ${t.pos}`)
  }
}

export function parse(src: string): FilterAST {
  const toks = lex(src)
  const p = new Parser(toks)
  const ast = p.parseExpr()
  if (p.peek().kind !== 'eof') {
    throw new Error(`trailing tokens at pos ${p.peek().pos}`)
  }
  return ast
}
