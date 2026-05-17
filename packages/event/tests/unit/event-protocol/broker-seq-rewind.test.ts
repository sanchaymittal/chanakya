import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { bootStores, closeStores, getSeqStore } from '../../../src/event-protocol/registry.js'
import { emit } from '../../../src/event-protocol/broker.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

// Mock the jsonl-events module so appendCEEvent can be made to throw.
vi.mock('../../../src/event-protocol/jsonl-events.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/event-protocol/jsonl-events.js')>()
  return {
    ...actual,
    appendCEEvent: vi.fn(),
  }
})

import * as jsonlEvents from '../../../src/event-protocol/jsonl-events.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
  vi.mocked(jsonlEvents.appendCEEvent).mockReset()
})

afterEach(async () => {
  vi.mocked(jsonlEvents.appendCEEvent).mockReset()
  await closeStores()
  await fix.cleanup()
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0',
    id: `id-${seq}`,
    source: `cnk://localhost/runtime/daemon/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1',
    subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1',
    runtime: 'cnk',
    agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('broker — sequence rewind on appendCEEvent failure (spec §7.4)', () => {
  it('rewinds subjectSeq when appendCEEvent throws so next nextSubjectSeq returns same value', async () => {
    const subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'
    const seq = getSeqStore()

    // Seed subject-seq to 4 (nextSubjectSeq 1..4).
    await seq.nextSubjectSeq(subject) // 1
    await seq.nextSubjectSeq(subject) // 2
    await seq.nextSubjectSeq(subject) // 3
    await seq.nextSubjectSeq(subject) // 4

    // appendCEEvent throws on the next emit (simulates ENOSPC/EACCES).
    vi.mocked(jsonlEvents.appendCEEvent).mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device')
    })

    // emit must reject since appendCEEvent throws.
    await expect(emit(envFor(subject, 5))).rejects.toThrow('ENOSPC')

    // After rewind, the projection is at 4 — next nextSubjectSeq returns 5 again.
    expect(await seq.nextSubjectSeq(subject)).toBe(5)
  })

  it('rewindSubjectSeq is observable via getSubjectSeq', async () => {
    const subject = 'xyz'
    const seq = getSeqStore()
    await seq.nextSubjectSeq(subject) // 1
    await seq.nextSubjectSeq(subject) // 2
    await seq.nextSubjectSeq(subject) // 3
    expect(seq.getSubjectSeq(subject)).toBe(3)
    await seq._rewindSubjectSeq(subject, 1)
    expect(seq.getSubjectSeq(subject)).toBe(1)
    // next call resumes monotonically from the rewound value
    expect(await seq.nextSubjectSeq(subject)).toBe(2)
  })

  it('rewind survives close + boot (durable JSONL record)', async () => {
    const subject = 'persist'
    let seq = getSeqStore()
    await seq.nextSubjectSeq(subject) // 1
    await seq.nextSubjectSeq(subject) // 2
    await seq.nextSubjectSeq(subject) // 3
    await seq._rewindSubjectSeq(subject, 1)
    await closeStores()
    await bootStores()
    seq = getSeqStore()
    // After replay, the latest applied set-record wins (rewind to 1).
    expect(await seq.nextSubjectSeq(subject)).toBe(2)
  })
})
