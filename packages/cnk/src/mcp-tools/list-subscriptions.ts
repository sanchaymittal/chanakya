import { getSubStore } from '../event-protocol/registry.js'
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
  lastSeenAt: string | null
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export function listSubscriptions(_input: ListSubscriptionsInput): ListedSub[] {
  const out: ListedSub[] = []
  for (const s of getSubStore().all()) {
    out.push({
      subId: s.sub_id,
      filter: s.filter,
      target: s.target_json,
      mode: s.mode,
      signed: s.signed,
      oneShot: s.one_shot,
      expiresAt: s.expires_at ?? null,
      lastSeenAt: s.last_seen_at ?? null,
      failureCount: s.failure_count,
      status: s.status,
      consumerLabel: s.consumer_label ?? null,
      createdAt: s.created_at,
    })
  }
  return out
}
