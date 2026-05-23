import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeCnkHome } from '../../daemon/tests/helpers/jsonl-fixture.js'
import { SeqStore } from '../src/storage/seq-store-jsonl'

describe('cross-recovery from events/*.jsonl', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('subject-seq reconciles to max of projection + max(envelope.sequence) in event JSONL', async () => {
    const s = new SeqStore(); await s.boot()
    await s.nextSubjectSeq('topic.x') // = 1
    await s.close()
    // simulate CEEnvelope records in event JSONL (broker.ts:30 durable-first invariant)
    // ON-DISK SHAPE: CEEnvelope is the top-level object — `env.subject` (UUID) +
    // `env.sequence` (STRING per types.ts — must parseInt). NOT nested under `envelope`.
    const eventLog = join(fix.home, 'events', 'topic.x.jsonl')
    for (let i = 2; i <= 5; i++) {
      await appendFile(eventLog, JSON.stringify({
        specversion: '1.0', id: `evt-${i}`, source: 'cnk://test', type: 'dev.cnk.subagent.terminal.v1',
        subject: 'topic.x', time: '2026-05-14T00:00:00Z', datacontenttype: 'application/json',
        dataschema: '', protocolversion: '1', runtime: 'cnk', agent: 'test',
        sequence: String(i), data: {},
      }) + '\n')
    }
    // boot fresh: should cross-recover to 5
    const fresh = new SeqStore(); await fresh.boot()
    expect(await fresh.nextSubjectSeq('topic.x')).toBe(6) // 5 + 1
    await fresh.close()
  })

  test('cross-recovery handles missing event JSONLs gracefully', async () => {
    const s = new SeqStore(); await s.boot()
    expect(await s.nextSubjectSeq('orphan')).toBe(1)
    await s.close()
  })
})
