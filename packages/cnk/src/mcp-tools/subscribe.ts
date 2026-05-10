import { ulid } from 'ulid'
import { isAbsolute } from 'node:path'
import { parse } from '../event-protocol/cesql/parser.js'
import { insertSub } from '../event-protocol/sub-store.js'
import { getRegistry } from '../event-protocol/registry.js'
import { genSigningKey } from '../event-protocol/hmac.js'
import type { NotifyTarget, Sub } from '../event-protocol/types.js'

export interface SubscribeInput {
  filter: string
  target: NotifyTarget
  mode?: 'structured' | 'binary'
  signed?: boolean
  oneShot?: boolean
  expiresAt?: string
  consumerLabel?: string
}

export interface SubscribeOutput {
  subId: string
  signingKey: string
  createdAt: string
}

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
      // env must be a plain object (no exotic prototypes)
      const proto = Object.getPrototypeOf(te.env as object)
      if (proto !== Object.prototype && proto !== null) {
        throw new Error('exec target.env must be a plain object')
      }
      const env = te.env as Record<string, unknown>
      // Keys reserved for dangerous linker injection or cnk's own env namespace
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

export function subscribe(input: SubscribeInput): SubscribeOutput {
  const target = validateTarget(input.target)
  if (input.expiresAt !== undefined && !Number.isFinite(Date.parse(input.expiresAt))) {
    throw new Error('expiresAt must be a valid RFC3339 timestamp')
  }
  const mode = input.mode ?? 'structured'
  const signed = input.signed ?? false
  if (mode === 'binary' && signed) {
    throw new Error('mode=binary with signed=true is forbidden in v1 (spec §2.7)')
  }
  const filterAST = parse(input.filter)  // throws on parse error
  const subId = `sub_${ulid()}`
  const signingKey = genSigningKey()
  const createdAt = new Date().toISOString()
  const sub: Sub = {
    subId,
    filter: input.filter,
    filterAST,
    target,
    mode,
    signed,
    oneShot: input.oneShot ?? false,
    signingKey,
    signingKeyPrev: null,
    signingKeyPrevValidUntil: null,
    expiresAt: input.expiresAt ?? null,
    lastSeenAt: createdAt,
    lastSeqByObject: new Map(),
    failureCount: 0,
    status: 'active',
    consumerLabel: input.consumerLabel ?? null,
    createdAt,
  }
  insertSub(sub)
  getRegistry().add(sub)
  return {
    subId,
    signingKey: signingKey.toString('base64'),
    createdAt,
  }
}
