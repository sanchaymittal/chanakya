import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../helpers/jsonl-fixture'
import { SubStore } from '../../../src/event-protocol/sub-store-jsonl'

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
})
