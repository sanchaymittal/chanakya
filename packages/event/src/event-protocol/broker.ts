import { appendCEEvent } from './jsonl-events.js'
import { getSubStore, getSeqStore, matchSubs } from './registry.js'
import { fileDriver } from './drivers/file.js'
import { execDriver } from './drivers/exec.js'
import { signEnvelope } from './hmac.js'
import type { CEEnvelope } from './types.js'
import type { SubscriptionState } from '@sanchaymittal/cnk-storage'

const FAILURE_QUARANTINE_THRESHOLD = 3
const PER_DRIVER_TIMEOUT_MS = 10_000

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`driver timeout after ${ms}ms`)), ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}

async function deliver(sub: SubscriptionState, env: CEEnvelope): Promise<void> {
  const sig = sub.signed && sub.signing_key
    ? await signEnvelope(sub.signing_key, env)
    : undefined
  if (sub.target_json.kind === 'file') return fileDriver(sub.target_json, env, sig)
  if (sub.target_json.kind === 'exec') return execDriver(sub.target_json, env, sig)
  throw new Error(`unsupported transport kind: ${(sub.target_json as { kind: string }).kind}`)
}

/**
 * Per-broker-tick set of oneShot sub_ids that have already been claimed for
 * this event. Prevents a concurrent emit() (which observes the projection
 * before our `subStore.delete()` settles) from delivering the same oneShot
 * sub twice.
 *
 * Single-threaded JS guarantees the Set.has + Set.add pair is atomic; we
 * clear entries opportunistically when delete persists or on a setTimeout(0)
 * tick to bound growth.
 */
const _oneShotClaimed = new Set<string>()

export async function emit(env: CEEnvelope): Promise<void> {
  // Durable-first invariant (spec §7.4): write JSONL before fan-out. If
  // appendCEEvent fails, rewind the subject sequence counter so the next
  // emit does not create a gap that consumers must reconcile.
  try {
    appendCEEvent(env)
  } catch (err) {
    const cur = Number(env.sequence)
    if (Number.isFinite(cur) && cur > 0) {
      try { await getSeqStore()._rewindSubjectSeq(env.subject, cur - 1) }
      catch { /* best-effort: rewind is a cleanup path; if it throws too, surface the original error */ }
    }
    throw err
  }

  // Snapshot the matched subs, then claim oneShots BEFORE awaiting any
  // driver. D6 race: a concurrent emit() running `matchSubs()` while our
  // `subStore.delete()` is mid-await would still see the projection entry —
  // gate via _oneShotClaimed.
  const matched = matchSubs(env).filter(s => !_oneShotClaimed.has(s.sub_id))
  if (matched.length === 0) return

  const subStore = getSubStore()
  const seqStore = getSeqStore()

  for (const sub of matched) {
    if (sub.one_shot) {
      _oneShotClaimed.add(sub.sub_id)
      // Schedule the durable delete; the in-memory projection update
      // happens inside SubStore.apply after the append completes, but
      // _oneShotClaimed gates any racing reader in the interim.
      //
      // CRITICAL: clear _oneShotClaimed ONLY on successful delete. If
      // appendAndSync inside SubStore.delete throws (ENOSPC/EIO), the
      // projection still contains the sub AND no tombstone is written.
      // Clearing the gate on failure would let a subsequent matching
      // emit() deliver to the same oneShot sub twice — a violation of
      // the one-shot contract. Leaving the gate held ensures future
      // emits skip this sub_id; recovery is via GC (expires_at) or a
      // process restart (no tombstone replays, sub remains live, gate
      // resets fresh).
      subStore.delete(sub.sub_id)
        .then(() => { _oneShotClaimed.delete(sub.sub_id) })
        .catch((err) => {
          // Leave _oneShotClaimed.has(sub.sub_id) === true so racing
          // emits skip it. Operator should observe via logs.
          console.error('[cnk] oneShot delete failed; gate remains held to prevent double-delivery:', err)
        })
    }
  }

  // Promise.allSettled ensures one failing/slow sub cannot block the others.
  const results = await Promise.allSettled(
    matched.map(s => withTimeout(PER_DRIVER_TIMEOUT_MS, deliver(s, env)))
  )

  const seq = parseInt(env.sequence, 10)
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!
    const sub = matched[i]!
    if (r.status === 'fulfilled') {
      sub.failure_count = 0
      // oneShot subs were claimed above — skip per-row writes that race the
      // pending delete (sub_id is tombstoned; updates would 404).
      if (!sub.one_shot) {
        await subStore.updateLastSeen(sub.sub_id)
        if (Number.isFinite(seq)) await seqStore.setSubSeq(sub.sub_id, env.subject, seq)
      }
    } else if (!sub.one_shot) {
      // oneShot already discarded at claim; failure tracking only applies to
      // surviving subs that may receive future events.
      sub.failure_count += 1
      await subStore.updateLastSeen(sub.sub_id)
      if (sub.failure_count >= FAILURE_QUARANTINE_THRESHOLD) {
        console.warn(`[cnk] subscription ${sub.sub_id} quarantined after ${sub.failure_count} delivery failures`)
        await subStore.quarantine(sub.sub_id, sub.failure_count)
      }
    }
  }
}
