/**
 * createTransientSubs — shared helper used by two dispatch paths:
 *   - daemon/spawn-runner.ts: out-of-process (daemon sets up subs before spawning child)
 *   - tools/dispatch.ts: in-process dispatch (inline mode, tests, mock adapter)
 *
 * Creates one oneShot subscription per notify target, scoped to the given
 * subagentId's terminal event. Runs in a single SQLite transaction; rolls back
 * any in-memory registry additions if the transaction throws.
 */
import { getRegistry } from './registry.js'
import { insertSub } from './sub-store.js'
import { genSigningKey } from './hmac.js'
import { parse } from './cesql/parser.js'
import { openDb } from './sqlite.js'
import { ulid } from 'ulid'
import type { Sub, NotifyTarget } from './types.js'
import { validateTarget } from '../mcp-tools/subscribe.js'

export function createTransientSubs(subagentId: string, notify: NotifyTarget[]): void {
  const validated = notify.map(t => validateTarget(t))
  const reg = getRegistry()
  const added: string[] = []
  try {
    openDb().transaction(() => {
      for (const target of validated) {
        const filter = `subject = '${subagentId}' AND type = 'dev.cnk.subagent.terminal.v1'`
        const subId = `sub_${ulid()}`
        const now = new Date().toISOString()
        const sub: Sub = {
          subId,
          filter,
          filterAST: parse(filter),
          target,
          mode: 'structured',
          signed: false,
          oneShot: true,
          signingKey: genSigningKey(),
          signingKeyPrev: null,
          signingKeyPrevValidUntil: null,
          expiresAt: null,
          lastSeenAt: now,
          lastSeqByObject: new Map(),
          failureCount: 0,
          status: 'active',
          consumerLabel: `transient:${subagentId}`,
          createdAt: now,
        }
        insertSub(sub)
        // Push BEFORE reg.add so a partial reg.add (which may set internal map
        // state before throwing) is still in the cleanup list. reg.remove on a
        // never-added id is a no-op, so the push-before-add ordering is safe.
        added.push(subId)
        reg.add(sub)
      }
    })()
  } catch (err) {
    for (const id of added) reg.remove(id)
    throw err
  }
}
