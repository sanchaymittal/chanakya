import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'
import { SubStore } from '../../../../daemon/src/storage/sub-store-jsonl.js'

describe('SubStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let store: SubStore
  beforeEach(async () => { fix = await makeCnkHome(); store = new SubStore(); await store.boot() })
  afterEach(async () => { await store.close(); await fix.cleanup() })

  test('create + read', async () => {
    const key = Buffer.alloc(64).fill(1)
    await store.create({ sub_id: 'sub1', filter: 's.x', target_json: { type: 'udp', host: '127.0.0.1', port: 5555 }, mode: 'structured', signed: true, one_shot: false, signing_key: key, consumer_label: 'a', expires_at: null })
    const got = store.get('sub1')
    expect(got?.filter).toBe('s.x')
    expect(Buffer.compare(got!.signing_key!, key)).toBe(0)
  })

  test('tombstone-vs-reuse forbidden (§4.1 invariant)', async () => {
    const key = Buffer.alloc(64).fill(2)
    await store.create({ sub_id: 'sub2', filter: 's.x', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.delete('sub2')
    expect(store.get('sub2')).toBeUndefined()
    await expect(store.create({ sub_id: 'sub2', filter: 's.y', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })).rejects.toThrow(/tombstone/)
  })

  test('rotate_key preserves prev', async () => {
    const k1 = Buffer.alloc(64).fill(3)
    const k2 = Buffer.alloc(64).fill(4)
    await store.create({ sub_id: 'r1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: k1 })
    await store.rotateKey('r1', k2, '2026-06-01T00:00:00Z')
    const got = store.get('r1')
    expect(Buffer.compare(got!.signing_key!, k2)).toBe(0)
    expect(Buffer.compare(got!.signing_key_prev!, k1)).toBe(0)
  })

  test('quarantine flips status', async () => {
    const key = Buffer.alloc(64).fill(5)
    await store.create({ sub_id: 'q1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.quarantine('q1', 5)
    expect(store.get('q1')?.status).toBe('quarantined')
  })

  test('boot replay restores state from log', async () => {
    const key = Buffer.alloc(64).fill(6)
    await store.create({ sub_id: 'b1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.close()
    const fresh = new SubStore()
    await fresh.boot()
    expect(fresh.get('b1')?.filter).toBe('s')
    await fresh.close()
  })

  test('boot replay restores tombstone-set (cannot reuse post-restart)', async () => {
    const key = Buffer.alloc(64).fill(7)
    await store.create({ sub_id: 't1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.delete('t1')
    await store.close()
    const fresh = new SubStore()
    await fresh.boot()
    await expect(fresh.create({ sub_id: 't1', filter: 's2', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })).rejects.toThrow(/tombstone/)
    await fresh.close()
  })

  test('tombstones persist across compaction + restart (P1: reuse-forbidden invariant)', async () => {
    // P1 from PR #425 code review: pre-fix, Compactor only persisted
    // `projection` (live subs). After Phase B unlinks .compacting, all delete
    // records vanish from disk → next boot loads snapshot with empty
    // tombstone set → re-creating the same sub_id silently succeeds,
    // breaking the §4.1 invariant. Fix: snapshot includes meta.tombstones.
    const key = Buffer.alloc(64).fill(8)
    await store.create({ sub_id: 'tc1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.delete('tc1')
    // store.tombstones now contains 'tc1'. Force compaction by directly
    // invoking the internal compactor with a relaxed projection (private
    // access via bracket notation — test-only fragility tolerated for P1).
    const internal = store as unknown as {
      compactor: { maybeCompact: (gp: () => unknown[], gm?: () => Record<string, unknown>) => Promise<boolean> }
      projection: Map<string, unknown>
      tombstones: Set<string>
    }
    // Bypass the threshold check by patching thresholds inline via private cast.
    const compactorAny = internal.compactor as unknown as {
      thresholds: { lines: number; bytes: number }
      maybeCompact: typeof internal.compactor.maybeCompact
    }
    compactorAny.thresholds = { lines: 0, bytes: 0 }
    const ran = await compactorAny.maybeCompact(
      () => Array.from(internal.projection.values()),
      () => ({ tombstones: Array.from(internal.tombstones) }),
    )
    expect(ran).toBe(true)
    await store.close()

    // Fresh store: boot loads snapshot — tombstones MUST be restored.
    const fresh = new SubStore()
    await fresh.boot()
    expect(fresh.isTombstoned('tc1')).toBe(true)
    await expect(
      fresh.create({ sub_id: 'tc1', filter: 's2', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    ).rejects.toThrow(/tombstone/)
    await fresh.close()
  })

  test('snapshot without meta.tombstones (pre-fix format) loads with empty tombstones (back-compat)', async () => {
    // Verifies snapshot.meta?.tombstones?? [] handling: if a snapshot was
    // written by pre-fix code (no `meta` field), boot must not throw and
    // must fall back to empty tombstones. Old DBs are wiped by
    // firstBootHousekeeping anyway — this just guards against startup crash.
    const { writeFile, mkdir } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    const { subsSnapPath } = await import('../../../../daemon/src/runtime/state-paths.js')
    await mkdir(dirname(subsSnapPath()), { recursive: true })
    // Hand-write a pre-fix snapshot (no `meta` field)
    await writeFile(subsSnapPath(), JSON.stringify({
      v: 1, snapshot_ts: '2026-05-13T00:00:00Z',
      source_log_line_count: 0, source_log_byte_offset: 0,
      projection: [],
    }), { mode: 0o600 })
    await store.close()
    const fresh = new SubStore()
    await fresh.boot() // must not throw
    expect(fresh.isTombstoned('anything')).toBe(false)
    await fresh.close()
  })
})
