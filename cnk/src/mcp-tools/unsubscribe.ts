import { deleteSub } from '../event-protocol/sub-store.js'
import { getRegistry } from '../event-protocol/registry.js'

export interface UnsubscribeInput { subId: string }
export interface UnsubscribeOutput { ok: boolean }

export function unsubscribe(input: UnsubscribeInput): UnsubscribeOutput {
  const reg = getRegistry()
  const existed = reg.get(input.subId) !== undefined
  if (!existed) return { ok: false }
  reg.remove(input.subId)
  deleteSub(input.subId)
  return { ok: true }
}
