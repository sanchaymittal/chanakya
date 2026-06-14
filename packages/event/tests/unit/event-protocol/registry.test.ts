import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootStores, closeStores, getSubStore, matchSubs } from '@sanchaymittal/cnk-event'
import { subscribe } from '../../../../daemon/src/rpc-tools/subscribe.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'
import type { CEEnvelope } from '@sanchaymittal/cnk-event'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  await fix.cleanup()
})

function envFor(subject: string): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: `cnk://localhost/runtime/daemon/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject, time: '2026-05-08T00:00:00Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code', sequence: '1',
    data: { terminal: 'done' },
  }
}

describe('matchSubs', () => {
  it('returns only subs whose filter evaluates true on the envelope', async () => {
    await subscribe({ filter: "subject = 'abc'", target: { kind: 'file', path: '/tmp/m1.ndjson' } })
    await subscribe({ filter: "subject = 'xyz'", target: { kind: 'file', path: '/tmp/m2.ndjson' } })
    const matched = matchSubs(envFor('abc'))
    expect(matched.length).toBe(1)
    expect(matched[0]!.filter).toContain("'abc'")
  })

  it('skips quarantined subs', async () => {
    const out = await subscribe({ filter: "subject = 'abc'", target: { kind: 'file', path: '/tmp/mq.ndjson' } })
    await getSubStore().quarantine(out.subId, 5)
    expect(matchSubs(envFor('abc'))).toEqual([])
  })

  it('skips subs whose expires_at has passed', async () => {
    await subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/me.ndjson' },
      expiresAt: '2000-01-01T00:00:00Z',
    })
    expect(matchSubs(envFor('abc'))).toEqual([])
  })
})

describe('bootStores singleton', () => {
  it('bootStores is idempotent — second call is a no-op', async () => {
    const a = getSubStore()
    await bootStores()
    const b = getSubStore()
    expect(a).toBe(b)
  })

  it('getSubStore throws if not booted', async () => {
    await closeStores()
    expect(() => getSubStore()).toThrow(/stores not booted/)
    // restore for afterEach close
    await bootStores()
  })
})
