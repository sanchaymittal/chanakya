import { getSubStore } from './registry.js'

const QUARANTINE_TTL_MS = 24 * 60 * 60_000
const TRANSIENT_TTL_MS = Number(process.env.CNK_TRANSIENT_SUB_TTL_MS ?? 86_400_000)

let _nowOverride: number | null = null

export function _setNowForTests(n: number | null): void { _nowOverride = n }

function now(): number { return _nowOverride ?? Date.now() }

/**
 * Returns the list of sub_ids that should be deleted at the given time `t`.
 * Pure: does no IO, exposed for unit tests + reused by `gcTick`.
 */
function _toDelete(t: number): string[] {
  const out: string[] = []
  for (const s of getSubStore().all()) {
    if (s.expires_at != null && Date.parse(s.expires_at) < t) {
      out.push(s.sub_id); continue
    }
    if (s.consumer_label?.startsWith('transient:') &&
        (t - Date.parse(s.created_at)) > TRANSIENT_TTL_MS) {
      out.push(s.sub_id); continue
    }
    if (s.status === 'quarantined' && s.last_seen_at != null &&
        (t - Date.parse(s.last_seen_at)) > QUARANTINE_TTL_MS) {
      out.push(s.sub_id); continue
    }
  }
  return out
}

export async function gcTick(): Promise<void> {
  const expired = _toDelete(now())
  if (expired.length > 0) await getSubStore().deleteBatch(expired)
}

let _gcTimer: NodeJS.Timeout | null = null

export function startGcTick(intervalMs = 60_000): void {
  if (_gcTimer !== null) return
  _gcTimer = setInterval(() => {
    // Detached promise: GC failures must not crash the daemon. The next
    // tick will retry.
    gcTick().catch((err) => {
      console.error('[cnk] gc tick failed', err)
    })
  }, intervalMs).unref()
}

export function stopGcTick(): void {
  if (_gcTimer !== null) {
    clearInterval(_gcTimer)
    _gcTimer = null
  }
}
