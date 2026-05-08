import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { insertSub } from '../../../src/event-protocol/sub-store.js'
import { Registry } from '../../../src/event-protocol/registry.js'
import type { CEEnvelope, Sub } from '../../../src/event-protocol/types.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-registry-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, type = 'dev.cnk.subagent.terminal.v1' as const): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type, subject, time: '2026-05-08T00:00:00Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code', sequence: '1',
    data: { terminal: 'done' },
  }
}

function subFor(subId: string, filter: string): Sub {
  // Defer parsing until the sub is added to the registry; tests use insertSub
  // which loads via parser.
  return {
    subId, filter, filterAST: undefined as unknown as Sub['filterAST'],
    target: { kind: 'file', path: '/tmp/x.ndjson' },
    mode: 'structured', signed: false, oneShot: false,
    signingKey: Buffer.alloc(48), signingKeyPrev: null, signingKeyPrevValidUntil: null,
    expiresAt: null, lastSeenAt: '2026-05-08T00:00:00.000Z',
    lastSeqByObject: new Map(), failureCount: 0, status: 'active',
    consumerLabel: null, createdAt: '2026-05-08T00:00:00.000Z',
  }
}

describe('Registry', () => {
  it('hydrate loads active subs from sqlite', () => {
    const s = subFor('sub_h', "subject = 'abc'")
    // insertSub doesn't read filterAST so populate via parser indirectly via re-load
    insertSub({ ...s, filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } })
    const reg = new Registry()
    reg.hydrate()
    expect(reg.size()).toBe(1)
  })

  it('match returns subs whose filter matches the envelope', () => {
    const reg = new Registry()
    reg.hydrate()
    insertSub({ ...subFor('sub_m1', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } })
    insertSub({ ...subFor('sub_m2', "subject = 'xyz'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'xyz' } } })
    reg.hydrate()
    const matched = reg.match(envFor('abc'))
    expect(matched.map(s => s.subId)).toEqual(['sub_m1'])
  })

  it('match skips quarantined subs', () => {
    const reg = new Registry()
    insertSub({ ...subFor('sub_q', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } }, status: 'quarantined' })
    reg.hydrate()
    expect(reg.match(envFor('abc'))).toEqual([])
  })

  it('add inserts a new sub into the in-mem map', () => {
    const reg = new Registry()
    reg.hydrate()
    const s: Sub = { ...subFor('sub_x', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } }
    reg.add(s)
    expect(reg.size()).toBe(1)
    expect(reg.match(envFor('abc')).length).toBe(1)
  })

  it('remove deletes from in-mem map', () => {
    const reg = new Registry()
    reg.hydrate()
    const s: Sub = { ...subFor('sub_r', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } }
    reg.add(s)
    reg.remove('sub_r')
    expect(reg.size()).toBe(0)
  })
})

import { getRegistry, _resetRegistryForTests } from '../../../src/event-protocol/registry.js'

describe('Registry singleton', () => {
  it('getRegistry returns same instance until reset', () => {
    const r1 = getRegistry()
    const r2 = getRegistry()
    expect(r1).toBe(r2)
    _resetRegistryForTests()
    const r3 = getRegistry()
    expect(r3).not.toBe(r1)
  })
})
