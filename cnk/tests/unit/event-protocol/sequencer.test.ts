import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { nextSeq, _resetSequencerForTests } from '../../../src/event-protocol/sequencer.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-seq-'))
  process.env.CNK_HOME = cnkHome
  _resetSequencerForTests()
})

afterEach(() => {
  closeDb()
  _resetSequencerForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sequencer', () => {
  it('starts at 1 for a new subject', () => {
    expect(nextSeq('abc')).toBe(1)
  })

  it('strictly monotonic per-subject', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
    expect(nextSeq('abc')).toBe(3)
  })

  it('per-subject independent', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('xyz')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
  })

  it('rehydrates from sqlite after process restart', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
    closeDb()
    _resetSequencerForTests()
    expect(nextSeq('abc')).toBe(3)
  })
})
