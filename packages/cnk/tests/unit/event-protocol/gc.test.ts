import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'
import { gcTick, _setNowForTests } from '../../../src/event-protocol/gc.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-gc-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _setNowForTests(null)
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('gcTick', () => {
  it('deletes subs whose expiresAt < now', () => {
    subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      expiresAt: '2000-01-01T00:00:00Z',
    })
    expect(getRegistry().size()).toBe(1)
    gcTick()
    expect(getRegistry().size()).toBe(0)
  })

  it('deletes quarantined subs whose lastSeenAt is > 24h ago', () => {
    const out = subscribe({
      filter: "subject = 'q'",
      target: { kind: 'file', path: '/tmp/q.ndjson' },
    })
    const sub = getRegistry().get(out.subId)!
    sub.status = 'quarantined'
    sub.lastSeenAt = '2000-01-01T00:00:00Z'
    _setNowForTests(Date.now())
    gcTick()
    expect(getRegistry().size()).toBe(0)
  })

  it('keeps active subs with no expiresAt', () => {
    subscribe({ filter: "subject = 'a'", target: { kind: 'file', path: '/tmp/a.ndjson' } })
    gcTick()
    expect(getRegistry().size()).toBe(1)
  })
})
