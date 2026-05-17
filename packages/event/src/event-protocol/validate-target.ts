import { isAbsolute } from 'node:path'
import type { NotifyTarget } from '@sanchaymittal/cnk-adapters'

const VALID_KINDS: ReadonlySet<string> = new Set(['file', 'exec'])

export function validateTarget(t: unknown): NotifyTarget {
  if (t === null || typeof t !== 'object') throw new Error('target must be an object')
  const obj = t as { kind?: unknown }
  if (typeof obj.kind !== 'string' || !VALID_KINDS.has(obj.kind)) {
    throw new Error('invalid target.kind; expected one of file|exec')
  }
  if (obj.kind === 'file') {
    const tp = t as { kind: string; path?: unknown }
    if (typeof tp.path !== 'string') throw new Error('target.path must be a string')
    if (!isAbsolute(tp.path) || tp.path.includes('..')) {
      throw new Error('file target.path must be an absolute path and must not contain ".."')
    }
  } else if (obj.kind === 'exec') {
    const te = t as { kind: string; cmd?: unknown; env?: unknown }
    if (typeof te.cmd !== 'string' || te.cmd.length === 0) throw new Error('exec target.cmd required')
    if (te.cmd.startsWith('./') || te.cmd.includes('..') || (te.cmd.includes('/') && !isAbsolute(te.cmd))) {
      throw new Error('exec cmd must be absolute path or PATH-resolvable name')
    }
    if (te.env !== undefined) {
      const proto = Object.getPrototypeOf(te.env as object)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error('exec target.env must be a plain object')
      }
      const env = te.env as Record<string, unknown>
      const BLOCKED_KEYS = new Set([
        'LD_PRELOAD',
        'LD_LIBRARY_PATH',
        'DYLD_INSERT_LIBRARIES',
        'DYLD_LIBRARY_PATH',
        'DYLD_FALLBACK_LIBRARY_PATH',
        'DYLD_FRAMEWORK_PATH',
      ])
      for (const key of Object.keys(env)) {
        if (typeof key !== 'string') throw new Error('exec target.env keys must be strings')
        if (BLOCKED_KEYS.has(key)) throw new Error(`exec target.env: key "${key}" is not allowed`)
        if (key.startsWith('CNK_')) throw new Error(`exec target.env: keys starting with "CNK_" are reserved`)
        if (typeof env[key] !== 'string') throw new Error(`exec target.env["${key}"] value must be a string`)
      }
    }
  }
  return t as NotifyTarget
}
