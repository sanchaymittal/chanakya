import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _resetForTests,
  appendEvent,
  deregisterAborter,
  getAborter,
  readEventsAfter,
  registerAborter,
} from '../src/subagent-store.js'

const VALID_SUBAGENT_ID = '11111111-1111-4111-8111-111111111111'
const INVALID_SUBAGENT_IDS = ['../foo', './foo', 'foo/bar', '..\\foo']

let tmpHome: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-store-audit-'))
  process.env.CNK_HOME = tmpHome
  _resetForTests()
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('subagent-store audit fixes', () => {
  for (const invalidSubagentId of INVALID_SUBAGENT_IDS) {
    it(`rejects invalid subagentId ${JSON.stringify(invalidSubagentId)} across public store entrypoints`, () => {
      expect(() =>
        registerAborter(invalidSubagentId, new AbortController()),
      ).toThrow(/invalid subagentId/i)
      expect(() => getAborter(invalidSubagentId)).toThrow(/invalid subagentId/i)
      expect(() => deregisterAborter(invalidSubagentId)).toThrow(
        /invalid subagentId/i,
      )
      expect(() =>
        appendEvent(invalidSubagentId, {
          type: 'message',
          text: 'should not write',
        }),
      ).toThrow(/invalid subagentId/i)
      expect(() => readEventsAfter(invalidSubagentId, 0, 10)).toThrow(
        /invalid subagentId/i,
      )
    })
  }

  it('serves hot tail reads from cache and keeps the cursor monotonic past the end', () => {
    for (let id = 1; id <= 100; id++) {
      appendEvent(VALID_SUBAGENT_ID, {
        type: 'message',
        text: `event ${id}`,
      })
    }

    const parseSpy = vi.spyOn(JSON, 'parse')

    const first = readEventsAfter(VALID_SUBAGENT_ID, 0, 200)
    expect(first.events).toHaveLength(100)
    expect(first.nextCursor).toBe(100)

    const parseCallsAfterFirstPoll = parseSpy.mock.calls.length

    for (let id = 101; id <= 105; id++) {
      appendEvent(VALID_SUBAGENT_ID, {
        type: 'message',
        text: `event ${id}`,
      })
    }

    const second = readEventsAfter(VALID_SUBAGENT_ID, 100, 200)
    expect(second.events).toHaveLength(5)
    expect(second.events[0]!.id).toBe(101)
    expect(second.nextCursor).toBe(105)
    expect(parseSpy.mock.calls.length - parseCallsAfterFirstPoll).toBe(0)

    const pastEnd = readEventsAfter(VALID_SUBAGENT_ID, 200, 200)
    expect(pastEnd.events).toEqual([])
    expect(pastEnd.nextCursor).toBe(200)
  })
})
