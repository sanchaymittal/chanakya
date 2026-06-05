import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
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

// ── fix-list r24-r27 — LRU + counter regressions ─────────────────────────

describe('subagent-store: cache + counter survive LRU evict and restart', () => {
  function mkUuid(n: number): string {
    const hex = n.toString(16).padStart(8, '0')
    return `${hex}-1111-4111-8111-111111111111`
  }

  it('R: readEventsAfter returns all events even after the entry was LRU-evicted (fix-list:122)', async () => {
    const id = mkUuid(0xaaaa)
    appendEvent(id, { type: 'message', text: 'one' })
    appendEvent(id, { type: 'message', text: 'two' })

    // Force LRU eviction by overflowing the hot cache cap.
    const HOT_EVENTS_CAP = 64
    for (let i = 0; i < HOT_EVENTS_CAP + 1; i++) {
      appendEvent(mkUuid(i + 1), { type: 'message', text: `noise-${i}` })
    }

    // Now append one more event for the original — cache will be re-seeded
    // with ONLY this event under the buggy implementation.
    appendEvent(id, { type: 'message', text: 'three' })

    const tail = readEventsAfter(id, 0, 100)
    // Must see all 3 events for `id`, not just the one after re-seed.
    expect(tail.events.length).toBe(3)
    const texts = tail.events.map((e) => (e.event as any).text)
    expect(texts).toEqual(['one', 'two', 'three'])
  })

  it('S: appendEvent seeds id-counter from disk after process-restart (fix-list:69/153)', () => {
    const id = mkUuid(0xbbbb)
    appendEvent(id, { type: 'message', text: 'pre-restart-1' })
    appendEvent(id, { type: 'message', text: 'pre-restart-2' })

    // Simulate process restart — clear in-memory counters but keep JSONL on disk.
    _resetForTests()

    const next = appendEvent(id, { type: 'message', text: 'post-restart' })
    // Must continue at id=3, not collide back to id=1.
    expect(next.id).toBe(3)

    // Tail should see all three with monotonic ids.
    const tail = readEventsAfter(id, 0, 100)
    expect(tail.events.map((e) => e.id)).toEqual([1, 2, 3])
  })
})

describe('subagent-store audit fixes', () => {
  it('creates subagent stream dir and JSONL with private modes', () => {
    appendEvent(VALID_SUBAGENT_ID, { type: 'message', text: 'private' })
    expect(statSync(join(tmpHome, 'subagents')).mode & 0o777).toBe(0o700)
    expect(statSync(join(tmpHome, 'subagents', `${VALID_SUBAGENT_ID}.jsonl`)).mode & 0o777).toBe(0o600)
  })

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

describe('subagent_started event intent field (regression guard)', () => {
  it('round-trips intent through appendEvent and readEventsAfter', () => {
    appendEvent(VALID_SUBAGENT_ID, {
      type: 'subagent_started',
      agent: 'claude-code',
      cwd: '/tmp',
      intent: 'review pr 422',
    })

    const { events } = readEventsAfter(VALID_SUBAGENT_ID, 0, 10)
    expect(events).toHaveLength(1)
    const stored = events[0]!.event
    if (stored.type !== 'subagent_started') throw new Error('expected subagent_started')
    expect(stored.intent).toBe('review pr 422')
  })

  it('round-trips undefined intent (backward-compat: existing JSONLs without intent field)', () => {
    appendEvent(VALID_SUBAGENT_ID, {
      type: 'subagent_started',
      agent: 'claude-code',
      cwd: '/tmp',
    })

    const { events } = readEventsAfter(VALID_SUBAGENT_ID, 0, 10)
    expect(events).toHaveLength(1)
    const stored = events[0]!.event
    if (stored.type !== 'subagent_started') throw new Error('expected subagent_started')
    expect(stored.intent).toBeUndefined()
  })
})
