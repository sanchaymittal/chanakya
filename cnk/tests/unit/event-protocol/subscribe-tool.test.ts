import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-sub-tool-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('mcp__cnk__subscribe', () => {
  it('returns subId, signingKey, createdAt; persists sub; returns key only once', () => {
    const out = subscribe({
      filter: "subject = 'abc' AND type = 'dev.cnk.subagent.terminal.v1'",
      target: { kind: 'file', path: '/tmp/x.ndjson' },
    })
    expect(out.subId).toMatch(/^sub_/)
    expect(out.signingKey).toMatch(/^[A-Za-z0-9+/=]+$/)
    expect(out.signingKey.length).toBeGreaterThan(40)
    expect(out.createdAt).toMatch(/^2\d{3}-/)
    expect(getRegistry().size()).toBe(1)
  })

  it('rejects mode:binary + signed:true', () => {
    expect(() => subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/binary-signed.ndjson' },
      mode: 'binary',
      signed: true,
    })).toThrow(/binary.*signed/i)
  })

  it('rejects malformed filter', () => {
    expect(() => subscribe({
      filter: 'a = ',
      target: { kind: 'file', path: '/tmp/y.ndjson' },
    })).toThrow()
  })

  it('rejects unknown target kind', () => {
    expect(() => subscribe({
      filter: "subject = 'a'",
      target: { kind: 'nope' as unknown as 'file', path: '/tmp/x' } as unknown as { kind: 'file'; path: string },
    })).toThrow(/target/i)
  })

  it('rejects exec target with relative cmd containing ..', () => {
    expect(() => subscribe({
      filter: "subject = 'a'",
      target: { kind: 'exec', cmd: '../etc/foo' },
    })).toThrow(/exec/i)
  })
})

import { unsubscribe } from '../../../src/mcp-tools/unsubscribe.js'

describe('mcp__cnk__unsubscribe', () => {
  it('removes sub from registry + sqlite', () => {
    const out = subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/u.ndjson' },
    })
    const r = unsubscribe({ subId: out.subId })
    expect(r).toEqual({ ok: true })
    expect(getRegistry().size()).toBe(0)
  })

  it('returns ok:false on unknown subId', () => {
    const r = unsubscribe({ subId: 'sub_does_not_exist' })
    expect(r).toEqual({ ok: false })
  })
})

import { listSubscriptions } from '../../../src/mcp-tools/list-subscriptions.js'

describe('mcp__cnk__list_subscriptions', () => {
  it('returns metadata for all active subs', () => {
    subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      consumerLabel: 'alpha',
    })
    subscribe({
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

import { subPing } from '../../../src/mcp-tools/sub-ping.js'
import { rotateSigningKey } from '../../../src/mcp-tools/rotate-signing-key.js'

describe('mcp__cnk__sub_ping', () => {
  it('refreshes lastSeenAt without delivering', () => {
    const out = subscribe({ filter: "subject = 'p'", target: { kind: 'file', path: '/tmp/p.ndjson' } })
    const before = getRegistry().get(out.subId)!.lastSeenAt
    const r = subPing({ subId: out.subId })
    expect(r.ok).toBe(true)
    expect(r.lastSeenAt >= before).toBe(true)
  })

  it('returns ok:false on unknown subId', () => {
    expect(subPing({ subId: 'sub_no' }).ok).toBe(false)
  })
})

describe('mcp__cnk__rotate_signing_key', () => {
  it('returns new key + grace window; old key stored in prev field', () => {
    const out = subscribe({ filter: "subject = 'k'", target: { kind: 'file', path: '/tmp/k.ndjson' } })
    const r = rotateSigningKey({ subId: out.subId })
    expect(r.newSigningKey).not.toBe(out.signingKey)
    expect(Date.parse(r.oldKeyValidUntil)).toBeGreaterThan(Date.now())
    const sub = getRegistry().get(out.subId)!
    expect(sub.signingKeyPrev).not.toBeNull()
  })

  it('throws on unknown subId', () => {
    expect(() => rotateSigningKey({ subId: 'sub_no' })).toThrow()
  })
})
