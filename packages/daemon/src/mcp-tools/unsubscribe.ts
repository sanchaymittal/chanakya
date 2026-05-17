import { getSubStore } from '../event-protocol/registry.js'

export interface UnsubscribeInput { subId: string }
export interface UnsubscribeOutput { ok: boolean }

export async function unsubscribe(input: UnsubscribeInput): Promise<UnsubscribeOutput> {
  const subStore = getSubStore()
  if (subStore.get(input.subId) === undefined) return { ok: false }
  await subStore.delete(input.subId)
  return { ok: true }
}
