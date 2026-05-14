import { getSubStore } from '../event-protocol/registry.js'

export interface SubPingInput { subId: string }
export interface SubPingOutput { ok: boolean; lastSeenAt: string }

export async function subPing(input: SubPingInput): Promise<SubPingOutput> {
  const subStore = getSubStore()
  const sub = subStore.get(input.subId)
  if (sub === undefined) return { ok: false, lastSeenAt: '' }
  await subStore.updateLastSeen(input.subId)
  // SubStore.apply writes the same ISO string we just persisted; re-read it
  // so callers see the canonical timestamp, not a duplicate Date.now().
  const updated = subStore.get(input.subId)
  return { ok: true, lastSeenAt: updated?.last_seen_at ?? new Date().toISOString() }
}
