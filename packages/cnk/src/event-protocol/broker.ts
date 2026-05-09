import { appendCEEvent } from './jsonl-events.js'
import { rewindSeq } from './sequencer.js'
import { getRegistry } from './registry.js'
import { fileDriver } from './drivers/file.js'
import { execDriver } from './drivers/exec.js'
import { signEnvelope } from './hmac.js'
import { quarantine, updateLastSeen, deleteSub, upsertSeq } from './sub-store.js'
import type { CEEnvelope, Sub } from './types.js'

const FAILURE_QUARANTINE_THRESHOLD = 3
const PER_DRIVER_TIMEOUT_MS = 10_000

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`driver timeout after ${ms}ms`)), ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}

async function deliver(sub: Sub, env: CEEnvelope): Promise<void> {
  const sig = sub.signed ? await signEnvelope(sub.signingKey, env) : undefined
  if (sub.target.kind === 'file') return fileDriver(sub.target, env, sig)
  if (sub.target.kind === 'exec') return execDriver(sub.target, env, sig)
  throw new Error(`unsupported transport kind: ${(sub.target as { kind: string }).kind}`)
}

export async function emit(env: CEEnvelope): Promise<void> {
  // Durable-first invariant (spec §7.4): write JSONL before fan-out.
  // If append fails, rewind the sequence counter so no gap is created.
  try {
    appendCEEvent(env)
  } catch (err) {
    const cur = Number(env.sequence)
    if (Number.isFinite(cur) && cur > 0) {
      rewindSeq(env.subject, cur - 1)
    }
    throw err
  }

  const reg = getRegistry()
  const matched = reg.match(env)
  if (matched.length === 0) return

  // Promise.allSettled ensures one failing/slow sub cannot block the others.
  const results = await Promise.allSettled(
    matched.map(s => withTimeout(PER_DRIVER_TIMEOUT_MS, deliver(s, env)))
  )

  const now = new Date().toISOString()
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!
    const sub = matched[i]!
    if (r.status === 'fulfilled') {
      sub.failureCount = 0
      sub.lastSeenAt = now
      sub.lastSeqByObject.set(env.subject, Number(env.sequence))
      updateLastSeen(sub.subId, now, 0)
      upsertSeq(sub.subId, env.subject, Number(env.sequence))
      if (sub.oneShot) {
        reg.remove(sub.subId)
        deleteSub(sub.subId)
      }
    } else {
      sub.failureCount += 1
      updateLastSeen(sub.subId, sub.lastSeenAt, sub.failureCount)
      if (sub.failureCount >= FAILURE_QUARANTINE_THRESHOLD) {
        sub.status = 'quarantined'
        quarantine(sub.subId)
      }
    }
  }
}
