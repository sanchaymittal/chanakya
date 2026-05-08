import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, openDb } from '../../../src/event-protocol/sqlite.js'
import { nextSeq, rewindSeq, _resetSequencerForTests } from '../../../src/event-protocol/sequencer.js'
import { _resetRegistryForTests } from '../../../src/event-protocol/registry.js'
import { emit } from '../../../src/event-protocol/broker.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

// Mock the jsonl-events module so appendCEEvent can be made to throw.
vi.mock('../../../src/event-protocol/jsonl-events.js', () => ({
  appendCEEvent: vi.fn(),
}))

import * as jsonlEvents from '../../../src/event-protocol/jsonl-events.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-seq-rewind-'))
  process.env.CNK_HOME = cnkHome
  _resetSequencerForTests()
  _resetRegistryForTests()
  vi.mocked(jsonlEvents.appendCEEvent).mockReset()
})

afterEach(() => {
  vi.mocked(jsonlEvents.appendCEEvent).mockReset()
  closeDb()
  _resetSequencerForTests()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0',
    id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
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
  it('rewinds _mem and sqlite when appendCEEvent throws, so nextSeq returns same seq not gap', async () => {
    const subject = 'abc'

    // Seed sequencer to 4 (nextSeq 1..4).
    nextSeq(subject) // 1
    nextSeq(subject) // 2
    nextSeq(subject) // 3
    nextSeq(subject) // 4

    // Next call would return 5 — that's what emit uses.
    // appendCEEvent will throw on this call (simulates ENOSPC/EACCES).
    vi.mocked(jsonlEvents.appendCEEvent).mockImplementationOnce(() => {
      throw new Error('ENOSPC: no space left on device')
    })

    const env = envFor(subject, 5)
    // emit must reject since appendCEEvent throws.
    await expect(emit(env)).rejects.toThrow('ENOSPC')

    // After rewind, nextSeq should return 5 again (NOT 6).
    const afterRewind = nextSeq(subject)
    expect(afterRewind).toBe(5)
  })

  it('rewind reflects in sqlite — direct DB query returns pre-throw value', async () => {
    const subject = 'abc'

    nextSeq(subject) // 1
    nextSeq(subject) // 2
    nextSeq(subject) // 3
    nextSeq(subject) // 4

    vi.mocked(jsonlEvents.appendCEEvent).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied')
    })

    const env = envFor(subject, 5)
    await expect(emit(env)).rejects.toThrow('EACCES')

    // Direct sqlite query — last_seq must be 4 (rewound from 5 back to 4).
    const db = openDb()
    const row = db.prepare(`SELECT last_seq FROM subagent_seq WHERE subject = ?`).get(subject) as { last_seq: number } | undefined
    expect(row?.last_seq).toBe(4)
  })

  it('rewindSeq exported from sequencer sets _mem and sqlite directly', () => {
    const subject = 'xyz'
    nextSeq(subject) // 1
    nextSeq(subject) // 2
    nextSeq(subject) // 3

    // Manually rewind to 1.
    rewindSeq(subject, 1)

    // nextSeq now returns 2 (1+1), not 4.
    expect(nextSeq(subject)).toBe(2)

    // Verify sqlite.
    const db = openDb()
    const row = db.prepare(`SELECT last_seq FROM subagent_seq WHERE subject = ?`).get(subject) as { last_seq: number } | undefined
    // After nextSeq(2) ran above, last_seq in DB is 2.
    expect(row?.last_seq).toBe(2)
  })
})
