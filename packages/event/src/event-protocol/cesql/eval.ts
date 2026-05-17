import type { FilterAST, CEEnvelope } from '../types.js'

function resolve(env: CEEnvelope, path: string[]): unknown {
  let cur: unknown = env
  for (const seg of path) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

function valueOf(node: FilterAST, env: CEEnvelope): unknown {
  if (node.kind === 'attr') return resolve(env, node.path)
  if (node.kind === 'lit') return node.value
  return undefined
}

function likeToRegex(pattern: string): RegExp {
  // Escape regex metacharacters except '%' which we translate to '.*'.
  let out = ''
  for (const ch of pattern) {
    if (ch === '%') out += '.*'
    else if ('\\.^$|?*+()[]{}'.indexOf(ch) >= 0) out += '\\' + ch
    else out += ch
  }
  return new RegExp('^' + out + '$', 's')
}

function cmp(a: unknown, b: unknown): number | null {
  if (a === undefined || b === undefined || a === null || b === null) return null
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') {
    if (a < b) return -1
    if (a > b) return 1
    return 0
  }
  return null
}

export function evalAST(ast: FilterAST, env: CEEnvelope): boolean {
  switch (ast.kind) {
    case 'and': return evalAST(ast.left, env) && evalAST(ast.right, env)
    case 'or':  return evalAST(ast.left, env) || evalAST(ast.right, env)
    case 'not': return !evalAST(ast.expr, env)
    case 'exists': {
      if (ast.left.kind !== 'attr') return false
      return resolve(env, ast.left.path) !== undefined
    }
    case 'eq': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
      const l = valueOf(ast.left, env)
      const r = valueOf(ast.right, env)
      if (ast.kind === 'eq') return l !== undefined && r !== undefined && l !== null && r !== null && l === r
      if (ast.kind === 'ne') return l !== undefined && r !== undefined && l !== null && r !== null && l !== r
      const c = cmp(l, r)
      if (c === null) return false
      switch (ast.kind) {
        case 'lt': return c < 0
        case 'le': return c <= 0
        case 'gt': return c > 0
        case 'ge': return c >= 0
      }
      return false
    }
    case 'in': {
      const l = valueOf(ast.left, env)
      if (l === undefined || l === null) return false
      for (const item of ast.right) {
        const v = valueOf(item, env)
        if (v !== undefined && v !== null && v === l) return true
      }
      return false
    }
    case 'like': {
      const l = valueOf(ast.left, env)
      if (typeof l !== 'string') return false
      return likeToRegex(ast.pattern).test(l)
    }
    case 'attr': case 'lit':
      return false  // not boolean by themselves
  }
}
