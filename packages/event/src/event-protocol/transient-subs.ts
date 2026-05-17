/**
 * createTransientSubs — shared helper used by two dispatch paths:
 *   - execution/dispatch.ts: out-of-process (daemon sets up subs before spawning child)
 *   - execution/dispatch.ts: in-process dispatch (inline mode, tests, mock adapter)
 *
 * Creates one oneShot subscription per notify target, scoped to the given
 * subagentId's terminal event. Each `SubStore.create()` is its own durable
 * append; partial failure leaves the previously-created subs in place
 * (acceptable: the daemon is the only writer and each row is independently
 * deliverable). The TTL for transient subs defaults to 24h — they're cleaned
 * up by the GC tick on the daemon process.
 */
import { ulid } from 'ulid'
import type { NotifyTarget } from '@sanchaymittal/cnk-adapters'
import { getSubStore } from './registry.js'
import { genSigningKey } from './hmac.js'
import { validateTarget } from './validate-target.js'

export async function createTransientSubs(subagentId: string, notify: NotifyTarget[]): Promise<void> {
  const validated = notify.map(t => validateTarget(t))
  const subStore = getSubStore()
  for (const target of validated) {
    const filter = `subject = '${subagentId}' AND type = 'dev.cnk.subagent.terminal.v1'`
    const subId = `sub_${ulid()}`
    await subStore.create({
      sub_id: subId,
      filter,
      target_json: target,
      mode: 'structured',
      signed: false,
      one_shot: true,
      signing_key: genSigningKey(),
      consumer_label: `transient:${subagentId}`,
    })
  }
}
