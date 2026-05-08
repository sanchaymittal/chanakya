import { openDb } from './sqlite.js'
import { parse } from './cesql/parser.js'
import type { Sub, NotifyTarget } from './types.js'

export function insertSub(sub: Sub): void {
  const db = openDb()
  db.prepare(`
    INSERT INTO subscriptions
      (sub_id, filter, target_json, mode, signed, one_shot, signing_key, signing_key_prev, signing_key_prev_valid_until, expires_at, last_seen_at, failure_count, status, consumer_label, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    sub.subId,
    sub.filter,
    JSON.stringify(sub.target),
    sub.mode,
    sub.signed ? 1 : 0,
    sub.oneShot ? 1 : 0,
    sub.signingKey,
    sub.signingKeyPrev,
    sub.signingKeyPrevValidUntil,
    sub.expiresAt,
    sub.lastSeenAt,
    sub.failureCount,
    sub.status,
    sub.consumerLabel,
    sub.createdAt,
  )
}

export function deleteSub(subId: string): void {
  const db = openDb()
  // Zero the key columns before deleting per spec §6.6 (key zeroing).
  db.prepare(`UPDATE subscriptions SET signing_key = ?, signing_key_prev = ? WHERE sub_id = ?`)
    .run(Buffer.alloc(48), null, subId)
  db.prepare(`DELETE FROM subscriptions WHERE sub_id = ?`).run(subId)
}

export function updateLastSeen(subId: string, lastSeenAt: string, failureCount: number): void {
  const db = openDb()
  db.prepare(`UPDATE subscriptions SET last_seen_at = ?, failure_count = ? WHERE sub_id = ?`)
    .run(lastSeenAt, failureCount, subId)
}

export function quarantine(subId: string): void {
  const db = openDb()
  db.prepare(`UPDATE subscriptions SET status = 'quarantined' WHERE sub_id = ?`).run(subId)
}

interface Row {
  sub_id: string
  filter: string
  target_json: string
  mode: 'structured' | 'binary'
  signed: number
  one_shot: number
  signing_key: Buffer
  signing_key_prev: Buffer | null
  signing_key_prev_valid_until: string | null
  expires_at: string | null
  last_seen_at: string
  failure_count: number
  status: 'active' | 'quarantined'
  consumer_label: string | null
  created_at: string
}

interface SeqRow { sub_id: string; subject: string; last_seq_delivered: number }

export function loadAll(): Sub[] {
  const db = openDb()
  const rows = db.prepare(`SELECT * FROM subscriptions`).all() as Row[]
  const seqRows = db.prepare(`SELECT * FROM subscription_seq`).all() as SeqRow[]
  const seqByOwner = new Map<string, Map<string, number>>()
  for (const sr of seqRows) {
    let m = seqByOwner.get(sr.sub_id)
    if (!m) { m = new Map(); seqByOwner.set(sr.sub_id, m) }
    m.set(sr.subject, sr.last_seq_delivered)
  }
  return rows.map((r): Sub => ({
    subId: r.sub_id,
    filter: r.filter,
    filterAST: parse(r.filter),
    target: JSON.parse(r.target_json) as NotifyTarget,
    mode: r.mode,
    signed: r.signed === 1,
    oneShot: r.one_shot === 1,
    signingKey: r.signing_key,
    signingKeyPrev: r.signing_key_prev,
    signingKeyPrevValidUntil: r.signing_key_prev_valid_until,
    expiresAt: r.expires_at,
    lastSeenAt: r.last_seen_at,
    lastSeqByObject: seqByOwner.get(r.sub_id) ?? new Map(),
    failureCount: r.failure_count,
    status: r.status,
    consumerLabel: r.consumer_label,
    createdAt: r.created_at,
  }))
}

export function upsertSeq(subId: string, subject: string, lastSeq: number): void {
  const db = openDb()
  db.prepare(`
    INSERT INTO subscription_seq(sub_id, subject, last_seq_delivered) VALUES (?,?,?)
    ON CONFLICT(sub_id, subject) DO UPDATE SET last_seq_delivered = excluded.last_seq_delivered
  `).run(subId, subject, lastSeq)
}

export function rotateKey(subId: string, newKey: Buffer, oldKey: Buffer, oldKeyValidUntil: string): void {
  const db = openDb()
  db.prepare(`
    UPDATE subscriptions
       SET signing_key = ?, signing_key_prev = ?, signing_key_prev_valid_until = ?
     WHERE sub_id = ?
  `).run(newKey, oldKey, oldKeyValidUntil, subId)
}
