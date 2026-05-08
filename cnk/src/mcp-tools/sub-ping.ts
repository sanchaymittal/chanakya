import { getRegistry } from '../event-protocol/registry.js'
import { updateLastSeen } from '../event-protocol/sub-store.js'

export interface SubPingInput { subId: string }
export interface SubPingOutput { ok: boolean; lastSeenAt: string }

export function subPing(input: SubPingInput): SubPingOutput {
  const sub = getRegistry().get(input.subId)
  if (sub === undefined) return { ok: false, lastSeenAt: '' }
  const now = new Date().toISOString()
  sub.lastSeenAt = now
  updateLastSeen(input.subId, now, sub.failureCount)
  return { ok: true, lastSeenAt: now }
}
