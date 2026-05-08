import { loadAll } from './sub-store.js'
import { evalAST } from './cesql/eval.js'
import type { Sub, CEEnvelope } from './types.js'

export class Registry {
  private subs = new Map<string, Sub>()

  hydrate(): void {
    this.subs.clear()
    for (const s of loadAll()) {
      this.subs.set(s.subId, s)
    }
  }

  add(sub: Sub): void {
    this.subs.set(sub.subId, sub)
  }

  remove(subId: string): void {
    this.subs.delete(subId)
  }

  size(): number {
    return this.subs.size
  }

  get(subId: string): Sub | undefined {
    return this.subs.get(subId)
  }

  /** All subs whose filter matches and that are active (not quarantined / expired). */
  match(env: CEEnvelope): Sub[] {
    const out: Sub[] = []
    const now = Date.now()
    for (const s of this.subs.values()) {
      if (s.status !== 'active') continue
      if (s.expiresAt !== null && Date.parse(s.expiresAt) < now) continue
      if (evalAST(s.filterAST, env)) out.push(s)
    }
    return out
  }

  all(): Iterable<Sub> {
    return this.subs.values()
  }

  shutdown(): void {
    // No persistent handle to close (in-memory Map). Idempotent no-op.
  }
}

let _singleton: Registry | null = null

export function getRegistry(): Registry {
  if (_singleton === null) {
    _singleton = new Registry()
    _singleton.hydrate()
  }
  return _singleton
}

export function _resetRegistryForTests(): void {
  _singleton = null
}
