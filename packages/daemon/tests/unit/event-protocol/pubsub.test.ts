import { describe, it, expect, beforeEach } from 'vitest'
import { Pubsub } from '../../../src/event-protocol/pubsub.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq), data: {},
  }
}

let pubsub: Pubsub

beforeEach(() => { pubsub = new Pubsub({ maxDepth: 3 }) })

describe('Pubsub', () => {
  it('publish + drain returns events in FIFO order', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    const drained = pubsub.drain('a')
    expect(drained.map(e => e.sequence)).toEqual(['1', '2'])
  })

  it('drain on unknown subject returns []', () => {
    expect(pubsub.drain('zzz')).toEqual([])
  })

  it('overflow drops oldest + tracks dropped sequences', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    pubsub.publish(envFor('a', 3))
    pubsub.publish(envFor('a', 4))
    const dropped = pubsub.takeDroppedSeqs('a')
    expect(dropped).toEqual([1])
    const drained = pubsub.drain('a')
    expect(drained.map(e => e.sequence)).toEqual(['2', '3', '4'])
  })

  it('takeDroppedSeqs clears the dropped set', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    pubsub.publish(envFor('a', 3))
    pubsub.publish(envFor('a', 4))
    expect(pubsub.takeDroppedSeqs('a').length).toBe(1)
    expect(pubsub.takeDroppedSeqs('a')).toEqual([])
  })
})
