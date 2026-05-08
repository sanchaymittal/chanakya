export type TokenKind =
  | 'ident' | 'string' | 'number'
  | 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'
  | 'and' | 'or' | 'not' | 'in' | 'like' | 'exists'
  | 'lparen' | 'rparen' | 'comma' | 'eof'

export interface Token {
  kind: TokenKind
  value?: string | number
  pos: number
}

const KEYWORDS: Record<string, TokenKind> = {
  AND: 'and', OR: 'or', NOT: 'not', IN: 'in', LIKE: 'like', EXISTS: 'exists',
}

export function lex(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue }
    const start = i
    if (c === '(') { out.push({ kind: 'lparen', pos: start }); i++; continue }
    if (c === ')') { out.push({ kind: 'rparen', pos: start }); i++; continue }
    if (c === ',') { out.push({ kind: 'comma', pos: start }); i++; continue }
    if (c === '=') { out.push({ kind: 'eq', pos: start }); i++; continue }
    if (c === '<') {
      i++
      if (src[i] === '=') { out.push({ kind: 'le', pos: start }); i++; continue }
      if (src[i] === '>') { out.push({ kind: 'ne', pos: start }); i++; continue }
      out.push({ kind: 'lt', pos: start }); continue
    }
    if (c === '>') {
      i++
      if (src[i] === '=') { out.push({ kind: 'ge', pos: start }); i++; continue }
      out.push({ kind: 'gt', pos: start }); continue
    }
    if (c === "'") {
      i++
      let v = ''
      let closed = false
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") { v += "'"; i += 2; continue }
        if (src[i] === "'") { closed = true; i++; break }
        v += src[i]
        i++
      }
      if (!closed) throw new Error(`unterminated string at pos ${start}`)
      out.push({ kind: 'string', value: v, pos: start }); continue
    }
    if (c >= '0' && c <= '9') {
      let v = ''
      while (i < src.length && src[i]! >= '0' && src[i]! <= '9') { v += src[i]; i++ }
      out.push({ kind: 'number', value: Number(v), pos: start }); continue
    }
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_') {
      let v = ''
      while (
        i < src.length &&
        (
          (src[i]! >= 'a' && src[i]! <= 'z') ||
          (src[i]! >= 'A' && src[i]! <= 'Z') ||
          (src[i]! >= '0' && src[i]! <= '9') ||
          src[i] === '_' || src[i] === '.'
        )
      ) { v += src[i]; i++ }
      const upper = v.toUpperCase()
      const kw = KEYWORDS[upper]
      if (kw !== undefined) { out.push({ kind: kw, pos: start }); continue }
      out.push({ kind: 'ident', value: v, pos: start }); continue
    }
    throw new Error(`unexpected character '${c}' at pos ${start}`)
  }
  out.push({ kind: 'eof', pos: i })
  return out
}
