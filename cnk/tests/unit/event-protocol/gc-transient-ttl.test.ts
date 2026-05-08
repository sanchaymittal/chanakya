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
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-gc-ttl-'))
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

describe('gcTick — transient sub 24h TTL (spec §7.5)', () => {
  it('deletes transient sub whose createdAt is > 24h ago (expiresAt null, status active)', () => {
    // Insert sub with consumerLabel='transient:abc', createdAt 25h ago, no expiresAt
    const out = subscribe({
      filter: "subject = 'x'",
      target: { kind: 'file', path: '/tmp/transient-ttl.ndjson' },
      consumerLabel: 'transient:abc',
    })
    // Manually backdate createdAt in registry to 25h ago
    const sub = getRegistry().get(out.subId)!
    sub.createdAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString()
    // sub.expiresAt is null, sub.status is 'active', sub.failureCount is 0
    expect(sub.expiresAt).toBeNull()
    expect(sub.status).toBe('active')

    gcTick()

    expect(getRegistry().size()).toBe(0)
  })

  it('keeps transient sub whose createdAt is < 24h ago', () => {
    const out = subscribe({
      filter: "subject = 'y'",
      target: { kind: 'file', path: '/tmp/transient-fresh.ndjson' },
      consumerLabel: 'transient:xyz',
    })
    // createdAt is just now — under TTL
    expect(getRegistry().get(out.subId)?.expiresAt).toBeNull()

    gcTick()

    expect(getRegistry().size()).toBe(1)
  })

  it('does NOT delete non-transient active sub with no expiresAt', () => {
    subscribe({
      filter: "subject = 'n'",
      target: { kind: 'file', path: '/tmp/normal.ndjson' },
      // no consumerLabel → null → not transient
    })
    expect(getRegistry().size()).toBe(1)

    gcTick()

    expect(getRegistry().size()).toBe(1)
  })
})
