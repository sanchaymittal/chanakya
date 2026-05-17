import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { subscribe } from '../../../../daemon/src/mcp-tools/subscribe.js'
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

describe('gcTick', () => {
  it('deletes subs whose expires_at < now', async () => {
    await subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      expiresAt: '2000-01-01T00:00:00Z',
    })
    expect(getSubStore().all().length).toBe(1)
    await gcTick()
    expect(getSubStore().all().length).toBe(0)
  })

  it('deletes quarantined subs whose last_seen_at is > 24h ago', async () => {
    const out = await subscribe({
      filter: "subject = 'q'",
      target: { kind: 'file', path: '/tmp/q.ndjson' },
    })
    // Drive the projection into the quarantine state — SubStore.quarantine
    // both persists and updates the in-memory projection. Then back-date
    // last_seen_at on the projection so gcTick treats it as expired.
    await getSubStore().quarantine(out.subId, 5)
    await getSubStore().updateLastSeen(out.subId)
    const s = getSubStore().get(out.subId)!
    s.last_seen_at = '2000-01-01T00:00:00Z'
    _setNowForTests(Date.now())
    await gcTick()
    expect(getSubStore().all().length).toBe(0)
  })

  it('keeps active subs with no expires_at', async () => {
    await subscribe({ filter: "subject = 'a'", target: { kind: 'file', path: '/tmp/a.ndjson' } })
    await gcTick()
    expect(getSubStore().all().length).toBe(1)
  })
})
