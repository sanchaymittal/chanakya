import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { subscribe } from '../../../../daemon/src/rpc-tools/subscribe.js'
import { gcTick, _setNowForTests } from '@sanchaymittal/cnk-event'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  _setNowForTests(null)
  await fix.cleanup()
})

describe('gcTick — transient sub 24h TTL (spec §7.5)', () => {
  it('deletes transient sub whose created_at is > 24h ago (expires_at null, status active)', async () => {
    const out = await subscribe({
      filter: "subject = 'x'",
      target: { kind: 'file', path: '/tmp/transient-ttl.ndjson' },
      consumerLabel: 'transient:abc',
    })
    // Backdate created_at on the in-memory projection to 25h ago. The
    // gcTick comparator reads this directly (no need to persist).
    const sub = getSubStore().get(out.subId)!
    sub.created_at = new Date(Date.now() - 25 * 3600 * 1000).toISOString()
    expect(sub.expires_at ?? null).toBeNull()
    expect(sub.status).toBe('active')

    await gcTick()

    expect(getSubStore().all().length).toBe(0)
  })

  it('keeps transient sub whose created_at is < 24h ago', async () => {
    const out = await subscribe({
      filter: "subject = 'y'",
      target: { kind: 'file', path: '/tmp/transient-fresh.ndjson' },
      consumerLabel: 'transient:xyz',
    })
    expect(getSubStore().get(out.subId)?.expires_at ?? null).toBeNull()

    await gcTick()

    expect(getSubStore().all().length).toBe(1)
  })

  it('does NOT delete non-transient active sub with no expires_at', async () => {
    await subscribe({
      filter: "subject = 'n'",
      target: { kind: 'file', path: '/tmp/normal.ndjson' },
      // no consumerLabel → undefined → not transient
    })
    expect(getSubStore().all().length).toBe(1)

    await gcTick()

    expect(getSubStore().all().length).toBe(1)
  })
})
