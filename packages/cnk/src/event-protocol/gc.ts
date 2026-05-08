import { getRegistry } from './registry.js'
import { deleteSub } from './sub-store.js'

const QUARANTINE_TTL_MS = 24 * 60 * 60_000
const TRANSIENT_TTL_MS = Number(process.env.CNK_TRANSIENT_SUB_TTL_MS ?? 86_400_000)

let _nowOverride: number | null = null

export function _setNowForTests(n: number | null): void { _nowOverride = n }

function now(): number { return _nowOverride ?? Date.now() }

export function gcTick(): void {
  const reg = getRegistry()
  const t = now()
  const toDelete: string[] = []
  for (const s of reg.all()) {
    if (s.expiresAt !== null && Date.parse(s.expiresAt) < t) {
      toDelete.push(s.subId); continue
    }
    if (s.consumerLabel?.startsWith('transient:') &&
        (t - Date.parse(s.createdAt)) > TRANSIENT_TTL_MS) {
      toDelete.push(s.subId); continue
    }
    if (s.status === 'quarantined' && (t - Date.parse(s.lastSeenAt)) > QUARANTINE_TTL_MS) {
      toDelete.push(s.subId); continue
    }
  }
  for (const id of toDelete) {
    reg.remove(id)
    deleteSub(id)
  }
}

let _gcTimer: NodeJS.Timeout | null = null

export function startGcTick(intervalMs = 60_000): void {
  if (_gcTimer !== null) return
  _gcTimer = setInterval(gcTick, intervalMs).unref()
}

export function stopGcTick(): void {
  if (_gcTimer !== null) {
    clearInterval(_gcTimer)
    _gcTimer = null
  }
}
