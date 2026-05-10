import { describe, it, expect } from 'vitest'
import type { Sub, CEEnvelope, NotifyTarget, FilterAST, SigBundle } from '../../../src/event-protocol/types.js'

describe('event-protocol types', () => {
  it('Sub has required fields', () => {
    const sub: Sub = {
      subId: 'sub_01HXY3K6T9V8R5MQDR9ZB6S7QF',
      filter: "subject = 'x'",
      filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'x' } } as FilterAST,
      target: { kind: 'file', path: '/tmp/out.ndjson' },
      mode: 'structured',
      signed: false,
      oneShot: false,
      signingKey: Buffer.alloc(48),
      signingKeyPrev: null,
      signingKeyPrevValidUntil: null,
      expiresAt: null,
      lastSeenAt: '2026-05-08T00:00:00.000Z',
      lastSeqByObject: new Map(),
      failureCount: 0,
      status: 'active',
      consumerLabel: null,
      createdAt: '2026-05-08T00:00:00.000Z',
    }
    expect(sub.subId).toBe('sub_01HXY3K6T9V8R5MQDR9ZB6S7QF')
  })

  it('NotifyTarget kinds are exhaustive (file | exec only; fifo and http removed in PR #402)', () => {
    const t1: NotifyTarget = { kind: 'file', path: '/tmp/x' }
    const t2: NotifyTarget = { kind: 'exec', cmd: '/bin/true' }
    expect([t1.kind, t2.kind]).toEqual(['file', 'exec'])
  })

  it('CEEnvelope has CloudEvents 1.0 mandatory attrs', () => {
    const env: CEEnvelope = {
      specversion: '1.0',
      id: '01HXY3K6T9V8R5MQDR9ZB6S7QF',
      source: 'cnk://localhost/runtime/cnk/subagent/abc',
      type: 'dev.cnk.subagent.terminal.v1',
      subject: 'abc',
      time: '2026-05-08T00:00:00.000Z',
      datacontenttype: 'application/json',
      dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
      protocolversion: '1',
      runtime: 'cnk',
      agent: 'claude-code',
      sequence: '1',
      data: {},
    }
    expect(env.specversion).toBe('1.0')
  })

  it('SigBundle shape', () => {
    const sig: SigBundle = { signature: 'sha256=deadbeef', nonce: '01HXY...', timestamp: '2026-05-08T00:00:00Z' }
    expect(sig.signature.startsWith('sha256=')).toBe(true)
  })
})
