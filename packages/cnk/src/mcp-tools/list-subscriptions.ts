import { getRegistry } from '../event-protocol/registry.js'
import type { NotifyTarget } from '../event-protocol/types.js'

export interface ListSubscriptionsInput {
  // future: filter on metadata; v1 ignores any input
}

export interface ListedSub {
  subId: string
  filter: string
  target: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  oneShot: boolean
  expiresAt: string | null
  lastSeenAt: string
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export function listSubscriptions(_input: ListSubscriptionsInput): ListedSub[] {
  const reg = getRegistry()
  const out: ListedSub[] = []
  for (const s of reg.all()) {
    out.push({
      subId: s.subId,
      filter: s.filter,
      target: s.target,
      mode: s.mode,
      signed: s.signed,
      oneShot: s.oneShot,
      expiresAt: s.expiresAt,
      lastSeenAt: s.lastSeenAt,
      failureCount: s.failureCount,
      status: s.status,
      consumerLabel: s.consumerLabel,
      createdAt: s.createdAt,
    })
  }
  return out
}
