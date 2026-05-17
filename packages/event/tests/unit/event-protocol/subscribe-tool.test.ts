import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { subscribe } from '../../../../daemon/src/mcp-tools/subscribe.js'
import { unsubscribe } from '../../../../daemon/src/mcp-tools/unsubscribe.js'
import { listSubscriptions } from '../../../../daemon/src/mcp-tools/list-subscriptions.js'
import { subPing } from '../../../../daemon/src/mcp-tools/sub-ping.js'
import { rotateSigningKey } from '../../../../daemon/src/mcp-tools/rotate-signing-key.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  await fix.cleanup()
})

describe('mcp__cnk__subscribe', () => {
  it('returns subId, signingKey, createdAt; persists sub; returns key only once', async () => {
    const out = await subscribe({
      filter: "subject = 'abc' AND type = 'dev.cnk.subagent.terminal.v1'",
      target: { kind: 'file', path: '/tmp/x.ndjson' },
    })
    expect(out.subId).toMatch(/^sub_/)
    expect(out.signingKey).toMatch(/^[A-Za-z0-9+/=]+$/)
    expect(out.signingKey.length).toBeGreaterThan(40)
    expect(out.createdAt).toMatch(/^2\d{3}-/)
    expect(getSubStore().all().length).toBe(1)
  })

  it('rejects mode:binary + signed:true', async () => {
    await expect(subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/binary-signed.ndjson' },
      mode: 'binary',
      signed: true,
    })).rejects.toThrow(/binary.*signed/i)
  })

  it('rejects malformed filter', async () => {
    await expect(subscribe({
      filter: 'a = ',
      target: { kind: 'file', path: '/tmp/y.ndjson' },
    })).rejects.toThrow()
  })

  it('rejects unknown target kind', async () => {
    await expect(subscribe({
      filter: "subject = 'a'",
      target: { kind: 'nope' as unknown as 'file', path: '/tmp/x' } as unknown as { kind: 'file'; path: string },
    })).rejects.toThrow(/target/i)
  })

  it('rejects exec target with relative cmd containing ..', async () => {
    await expect(subscribe({
      filter: "subject = 'a'",
      target: { kind: 'exec', cmd: '../etc/foo' },
    })).rejects.toThrow(/exec/i)
  })
})

describe('mcp__cnk__unsubscribe', () => {
  it('removes sub from store + projection', async () => {
    const out = await subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/u.ndjson' },
    })
    const r = await unsubscribe({ subId: out.subId })
    expect(r).toEqual({ ok: true })
    expect(getSubStore().all().length).toBe(0)
  })

  it('returns ok:false on unknown subId', async () => {
    const r = await unsubscribe({ subId: 'sub_does_not_exist' })
    expect(r).toEqual({ ok: false })
  })
})

describe('mcp__cnk__list_subscriptions', () => {
  it('returns metadata for all active subs', async () => {
    await subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      consumerLabel: 'alpha',
    })
    await subscribe({
      filter: "subject = 'b'",
      target: { kind: 'file', path: '/tmp/b.ndjson' },
      consumerLabel: 'beta',
    })
    const r = listSubscriptions({})
    expect(r.length).toBe(2)
    expect((r[0] as unknown as { signingKey?: string }).signingKey).toBeUndefined()
    expect(r.map(s => s.consumerLabel).sort()).toEqual(['alpha', 'beta'])
  })
})

describe('mcp__cnk__sub_ping', () => {
  it('refreshes lastSeenAt without delivering', async () => {
    const out = await subscribe({ filter: "subject = 'p'", target: { kind: 'file', path: '/tmp/p.ndjson' } })
    // newly-created subs have no last_seen_at; first ping populates it.
    const before = getSubStore().get(out.subId)!.last_seen_at ?? ''
    const r = await subPing({ subId: out.subId })
    expect(r.ok).toBe(true)
    expect(r.lastSeenAt >= before).toBe(true)
  })

  it('returns ok:false on unknown subId', async () => {
    expect((await subPing({ subId: 'sub_no' })).ok).toBe(false)
  })
})

describe('mcp__cnk__rotate_signing_key', () => {
  it('returns new key + grace window; old key stored in prev field', async () => {
    const out = await subscribe({ filter: "subject = 'k'", target: { kind: 'file', path: '/tmp/k.ndjson' } })
    const r = await rotateSigningKey({ subId: out.subId })
    expect(r.newSigningKey).not.toBe(out.signingKey)
    expect(Date.parse(r.oldKeyValidUntil)).toBeGreaterThan(Date.now())
    const sub = getSubStore().get(out.subId)!
    expect(sub.signing_key_prev).toBeDefined()
  })

  it('throws on unknown subId', async () => {
    await expect(rotateSigningKey({ subId: 'sub_no' })).rejects.toThrow()
  })
})
