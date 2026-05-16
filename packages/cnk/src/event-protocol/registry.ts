/**
 * Store singletons for the daemon process.
 *
 * Phase 5 deepens the storage seam: durable JSONL store modules now live
 * under `src/storage/`, with compatibility shims kept at the old paths.
 * Callers boot them once at daemon start (`bootStores()`), then access via
 * the typed getters.
 *
 * Getters throw a helpful error if `bootStores()` has not yet run — guarding
 * against the previous "auto-hydrate on first use" footgun where a CNK_HOME
 * change in tests would silently target the previous store's files.
 */
import { SubStore, type SubscriptionState } from '../storage/sub-store-jsonl.js'
import { SeqStore } from '../storage/seq-store-jsonl.js'
import { PidStore } from '../storage/pid-store-jsonl.js'
import { evalAST } from './cesql/eval.js'
import { parse } from './cesql/parser.js'
import type { CEEnvelope } from './types.js'

let _subStore: SubStore | null = null
let _seqStore: SeqStore | null = null
let _pidStore: PidStore | null = null

export async function bootStores(): Promise<void> {
  if (_subStore !== null && _seqStore !== null && _pidStore !== null) return
  _subStore = new SubStore()
  _seqStore = new SeqStore()
  _pidStore = new PidStore()
  await Promise.all([_subStore.boot(), _seqStore.boot(), _pidStore.boot()])
}

export function getSubStore(): SubStore {
  if (_subStore === null) throw new Error('stores not booted — call bootStores() first')
  return _subStore
}

export function getSeqStore(): SeqStore {
  if (_seqStore === null) throw new Error('stores not booted — call bootStores() first')
  return _seqStore
}

export function getPidStore(): PidStore {
  if (_pidStore === null) throw new Error('stores not booted — call bootStores() first')
  return _pidStore
}

export async function closeStores(): Promise<void> {
  await Promise.all([_subStore?.close(), _seqStore?.close(), _pidStore?.close()])
  _subStore = null
  _seqStore = null
  _pidStore = null
}

/** Test-only — fully drops singletons without awaiting close. Use sparingly. */
export function _resetStoresForTests(): void {
  _subStore = null
  _seqStore = null
  _pidStore = null
}

// Back-compat alias for the previous `_resetRegistryForTests()` helper. Removes
// a long tail of mechanical churn in tests that don't yet need the new boot/close
// dance. New tests should prefer `bootStores()` + `closeStores()`.
export const _resetRegistryForTests = _resetStoresForTests

// ---------------------------------------------------------------------------
// Filter matching — moved here so broker.ts + gc.ts don't need to know about
// the AST parser. SubscriptionState stores filter as a raw string; we parse
// lazily and cache the AST on a side-table keyed by sub_id+filter so a sub
// whose filter is updated invalidates automatically.
// ---------------------------------------------------------------------------
const _astCache = new Map<string, ReturnType<typeof parse>>()
function _astFor(s: SubscriptionState): ReturnType<typeof parse> {
  const key = `${s.sub_id}::${s.filter}`
  const hit = _astCache.get(key)
  if (hit) return hit
  const ast = parse(s.filter)
  _astCache.set(key, ast)
  return ast
}

/**
 * Returns all subs whose filter matches `env` and that are currently
 * deliverable (active, not expired).
 */
export function matchSubs(env: CEEnvelope): SubscriptionState[] {
  const out: SubscriptionState[] = []
  const now = Date.now()
  for (const s of getSubStore().all()) {
    if (s.status !== 'active') continue
    if (s.expires_at != null && Date.parse(s.expires_at) < now) continue
    if (evalAST(_astFor(s), env)) out.push(s)
  }
  return out
}

/** Re-export for legacy/test imports that still want the class symbol. */
export { SubStore } from '../storage/sub-store-jsonl.js'
export { SeqStore } from '../storage/seq-store-jsonl.js'
export { PidStore } from '../storage/pid-store-jsonl.js'
