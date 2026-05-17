import { readFile } from 'node:fs/promises'
import { AppendLog, Compactor, Snapshot } from './jsonl-store.js'
import { subsLogPath, subsSnapPath } from '@sanchaymittal/cnk-runtime'
import type { NotifyTarget } from '@sanchaymittal/cnk-adapters'

export interface SubscriptionState {
  sub_id: string
  filter: string
  target_json: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  one_shot: boolean
  signing_key?: Buffer
  signing_key_prev?: Buffer
  signing_key_prev_valid_until?: string | null
  expires_at?: string | null
  last_seen_at?: string | null
  failure_count: number
  status: 'active' | 'quarantined'
  consumer_label?: string
  created_at: string
}

type SubRecord =
  | { v: 1; op: 'create'; ts: string; sub_id: string; filter: string; target_json: NotifyTarget; mode: 'structured' | 'binary'; signed: boolean; one_shot: boolean; signing_key_b64: string; signing_key_prev_b64?: string | null; signing_key_prev_valid_until?: string | null; expires_at?: string | null; consumer_label?: string; status?: 'active' | 'quarantined' }
  | { v: 1; op: 'update_last_seen'; ts: string; sub_id: string; last_seen_at: string }
  | { v: 1; op: 'rotate_key'; ts: string; sub_id: string; signing_key_b64: string; signing_key_prev_b64: string; signing_key_prev_valid_until: string }
  | { v: 1; op: 'quarantine'; ts: string; sub_id: string; failure_count: number }
  | { v: 1; op: 'delete'; ts: string; sub_id: string }

export class SubStore {
  private projection = new Map<string, SubscriptionState>()
  private tombstones = new Set<string>()
  private log = new AppendLog(subsLogPath())
  private snap = new Snapshot<SubscriptionState>(subsSnapPath())
  private compactor = new Compactor<SubscriptionState>(this.log, this.snap, { lines: 50_000, bytes: 8 * 1024 * 1024 })

  async boot(): Promise<void> {
    await this.snap.clearCrashResidue()
    const snapshot = await this.snap.load()
    if (snapshot) {
      for (const s of snapshot.projection) this.projection.set(s.sub_id, this.hydrateBuf(s))
      // Restore tombstones from snapshot meta. Pre-2026-05-14 snapshots
      // lack this field — treat as empty (acceptable, since the only known
      // pre-tombstone-persistence snapshots predate the P1 fix).
      const tomb = snapshot.meta?.tombstones
      if (Array.isArray(tomb)) for (const id of tomb) if (typeof id === 'string') this.tombstones.add(id)
    }
    // tail replay
    const tail = await readFile(subsLogPath(), 'utf8').catch(() => '')
    // simplest correct: parse all lines; rely on idempotency. Optimization (offset seek) deferred.
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue
      try { this.apply(JSON.parse(line) as SubRecord) }
      catch { throw new Error(`subs.jsonl interior corruption — start with --repair`) }
    }
  }

  private hydrateBuf(s: SubscriptionState): SubscriptionState {
    // when loaded from snapshot, signing_key may be serialized — normalize
    if (s.signing_key && !(s.signing_key instanceof Buffer)) {
      s.signing_key = Buffer.from((s.signing_key as any) as string, 'base64')
    }
    if (s.signing_key_prev && !(s.signing_key_prev instanceof Buffer)) {
      s.signing_key_prev = Buffer.from((s.signing_key_prev as any) as string, 'base64')
    }
    return s
  }

  private apply(r: SubRecord): void {
    const now = r.ts
    switch (r.op) {
      case 'create': {
        if (this.tombstones.has(r.sub_id)) throw new Error(`sub_id ${r.sub_id} is tombstoned — reuse forbidden`)
        this.projection.set(r.sub_id, {
          sub_id: r.sub_id, filter: r.filter, target_json: r.target_json,
          mode: r.mode, signed: r.signed, one_shot: r.one_shot,
          signing_key: Buffer.from(r.signing_key_b64, 'base64'),
          signing_key_prev: r.signing_key_prev_b64 ? Buffer.from(r.signing_key_prev_b64, 'base64') : undefined,
          signing_key_prev_valid_until: r.signing_key_prev_valid_until ?? null,
          expires_at: r.expires_at ?? null, last_seen_at: null,
          failure_count: 0, status: r.status ?? 'active',
          consumer_label: r.consumer_label, created_at: now,
        })
        return
      }
      case 'update_last_seen': {
        const s = this.projection.get(r.sub_id); if (s) s.last_seen_at = r.last_seen_at
        return
      }
      case 'rotate_key': {
        const s = this.projection.get(r.sub_id); if (s) {
          s.signing_key = Buffer.from(r.signing_key_b64, 'base64')
          s.signing_key_prev = Buffer.from(r.signing_key_prev_b64, 'base64')
          s.signing_key_prev_valid_until = r.signing_key_prev_valid_until
        }
        return
      }
      case 'quarantine': {
        const s = this.projection.get(r.sub_id); if (s) { s.status = 'quarantined'; s.failure_count = r.failure_count }
        return
      }
      case 'delete': {
        this.projection.delete(r.sub_id); this.tombstones.add(r.sub_id)
        return
      }
      default: {
        // exhaustive guard — if SubRecord gains a new op, TS errors here
        const _exhaustive: never = r
        return _exhaustive
      }
    }
  }

  async create(input: { sub_id: string; filter: string; target_json: NotifyTarget; mode: 'structured' | 'binary'; signed: boolean; one_shot: boolean; signing_key: Buffer; signing_key_prev?: Buffer; signing_key_prev_valid_until?: string | null; expires_at?: string | null; consumer_label?: string }): Promise<void> {
    if (this.tombstones.has(input.sub_id)) throw new Error(`sub_id ${input.sub_id} is tombstoned — reuse forbidden`)
    const rec: SubRecord = {
      v: 1, op: 'create', ts: new Date().toISOString(),
      sub_id: input.sub_id, filter: input.filter, target_json: input.target_json,
      mode: input.mode, signed: input.signed, one_shot: input.one_shot,
      signing_key_b64: input.signing_key.toString('base64'),
      signing_key_prev_b64: input.signing_key_prev?.toString('base64') ?? null,
      signing_key_prev_valid_until: input.signing_key_prev_valid_until ?? null,
      expires_at: input.expires_at ?? null,
      consumer_label: input.consumer_label,
    }
    await this.log.appendAndSync(rec)
    this.apply(rec)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  async updateLastSeen(sub_id: string): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'update_last_seen', ts: new Date().toISOString(), sub_id, last_seen_at: new Date().toISOString() }
    await this.log.appendNoSync(rec)
    this.apply(rec)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  async rotateKey(sub_id: string, newKey: Buffer, prevValidUntil: string): Promise<void> {
    const cur = this.projection.get(sub_id); if (!cur?.signing_key) throw new Error('sub missing or has no key')
    const rec: SubRecord = { v: 1, op: 'rotate_key', ts: new Date().toISOString(), sub_id, signing_key_b64: newKey.toString('base64'), signing_key_prev_b64: cur.signing_key.toString('base64'), signing_key_prev_valid_until: prevValidUntil }
    await this.log.appendAndSync(rec)
    this.apply(rec)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  async quarantine(sub_id: string, failureCount: number): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'quarantine', ts: new Date().toISOString(), sub_id, failure_count: failureCount }
    await this.log.appendAndSync(rec)
    this.apply(rec)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  async delete(sub_id: string): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'delete', ts: new Date().toISOString(), sub_id }
    await this.log.appendAndSync(rec)
    this.apply(rec)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  async deleteBatch(ids: string[]): Promise<void> {
    const recs: SubRecord[] = ids.map((sub_id) => ({ v: 1, op: 'delete' as const, ts: new Date().toISOString(), sub_id }))
    await this.log.appendBatchAndSync(recs)
    for (const r of recs) this.apply(r)
    await this.compactor.maybeCompact(
      () => Array.from(this.projection.values()),
      () => ({ tombstones: Array.from(this.tombstones) }),
    )
  }

  get(sub_id: string): SubscriptionState | undefined { return this.projection.get(sub_id) }
  all(): SubscriptionState[] { return Array.from(this.projection.values()) }
  isTombstoned(sub_id: string): boolean { return this.tombstones.has(sub_id) }

  async close(): Promise<void> { await this.log.close() }
}
