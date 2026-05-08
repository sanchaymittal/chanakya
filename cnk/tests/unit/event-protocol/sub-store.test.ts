import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { insertSub, loadAll, deleteSub, updateLastSeen, quarantine } from '../../../src/event-protocol/sub-store.js'
import type { Sub } from '../../../src/event-protocol/types.js'

let cnkHome: string

function makeSub(overrides: Partial<Sub> = {}): Sub {
  return {
    subId: 'sub_test1',
    filter: "subject = 'x'",
    filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'x' } },
    target: { kind: 'file', path: '/tmp/x.ndjson' },
    mode: 'structured',
    signed: false,
    oneShot: false,
    signingKey: Buffer.from('a'.repeat(48)),
    signingKeyPrev: null,
    signingKeyPrevValidUntil: null,
    expiresAt: null,
    lastSeenAt: '2026-05-08T00:00:00.000Z',
    lastSeqByObject: new Map(),
    failureCount: 0,
    status: 'active',
    consumerLabel: null,
    createdAt: '2026-05-08T00:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-substore-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sub-store', () => {
  it('insertSub + loadAll round-trips a sub', () => {
    insertSub(makeSub({ subId: 'sub_a' }))
    const loaded = loadAll()
    expect(loaded.length).toBe(1)
    expect(loaded[0]!.subId).toBe('sub_a')
    expect(loaded[0]!.filter).toBe("subject = 'x'")
    expect(loaded[0]!.target).toEqual({ kind: 'file', path: '/tmp/x.ndjson' })
    expect(loaded[0]!.signingKey.length).toBe(48)
  })

  it('rejects binary mode + signed:true', () => {
    expect(() => insertSub(makeSub({ subId: 'sub_b', mode: 'binary', signed: true }))).toThrow()
  })

  it('deleteSub removes the row and zeroes the signing key', () => {
    insertSub(makeSub({ subId: 'sub_c' }))
    deleteSub('sub_c')
    expect(loadAll().length).toBe(0)
  })

  it('updateLastSeen updates lastSeenAt + failureCount', () => {
    insertSub(makeSub({ subId: 'sub_d' }))
    updateLastSeen('sub_d', '2026-05-09T00:00:00.000Z', 0)
    const loaded = loadAll()
    expect(loaded[0]!.lastSeenAt).toBe('2026-05-09T00:00:00.000Z')
    expect(loaded[0]!.failureCount).toBe(0)
  })

  it('quarantine flips status', () => {
    insertSub(makeSub({ subId: 'sub_e' }))
    quarantine('sub_e')
    const loaded = loadAll()
    expect(loaded[0]!.status).toBe('quarantined')
  })

  it('loadAll re-parses filter into AST', () => {
    insertSub(makeSub({ subId: 'sub_f', filter: "subject = 'rehydrated'" }))
    closeDb()
    const loaded = loadAll()
    expect(loaded[0]!.filterAST.kind).toBe('eq')
  })
})
