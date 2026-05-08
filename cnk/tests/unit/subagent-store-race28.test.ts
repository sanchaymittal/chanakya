/**
 * Tests for race-28 audit findings in subagent-store.ts.
 * Finding refs: L96 (OOM), L101 (silent-skip), L122 (LRU), L129 (sweep-O(n)),
 *               L151 (counter-cleanup), L219 (off-by-one), L239 (terminalReached).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _resetForTests,
  _getCountersSizeForTest,
  appendEvent,
  readEventsAfter,
  HOT_EVENTS_CAP,
} from '../../src/subagent-store.js'

function makeUUID(n: number): string {
  const hex = n.toString(16).padStart(8, '0')
  return `${hex}-1111-4111-8111-111111111111`
}

const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'

let tmpHome: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-r28-'))
  process.env.CNK_HOME = tmpHome
  _resetForTests()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

// ── L96: stream large JSONL (OOM fix) ──────────────────────────────────────
// NOTE: Functional correctness test only (test was green before streaming fix too).
// The fix uses readline.createInterface; asserting the streaming path requires
// integration-level verification that the file is never fully loaded into one string.

describe('L96: readAllEvents streams rather than loads entire file into memory', () => {
  it('reads a large JSONL file without OOM: returns events from the tail cap (256 KB)', () => {
    // Write a large file (~500 KB for 5000 events). The 256 KB cap reads roughly
    // the last half. Verify: no crash, last event (id=5000) is present, events
    // are ordered and monotonic.
    const dir = join(tmpHome, 'subagents')
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${ID_A}.jsonl`)
    let content = ''
    for (let i = 1; i <= 5000; i++) {
      content += JSON.stringify({ id: i, ts: new Date().toISOString(), event: { type: 'message', text: `msg-${i}` } }) + '\n'
    }
    writeFileSync(filePath, content, 'utf8')

    const result = readEventsAfter(ID_A, 0, 10000)
    // Must not throw. Must include the last event (id=5000).
    expect(result.events.length).toBeGreaterThan(0)
    const lastEvent = result.events[result.events.length - 1]!
    expect(lastEvent.id).toBe(5000)
    // Events must be monotonically increasing
    for (let i = 1; i < result.events.length; i++) {
      expect(result.events[i]!.id).toBeGreaterThan(result.events[i - 1]!.id)
    }
  })

  it('readLastIdFromDisk handles large files: appendEvent after restart seeds correctly', () => {
    const dir = join(tmpHome, 'subagents')
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${ID_A}.jsonl`)
    let content = ''
    for (let i = 1; i <= 3000; i++) {
      content += JSON.stringify({ id: i, ts: new Date().toISOString(), event: { type: 'message', text: `msg-${i}` } }) + '\n'
    }
    writeFileSync(filePath, content, 'utf8')

    _resetForTests()

    const next = appendEvent(ID_A, { type: 'message', text: 'after-restart' })
    expect(next.id).toBe(3001)
  })
})

// ── L101: warn on malformed JSONL ──────────────────────────────────────────

describe('L101: malformed JSONL lines produce a console.warn with line number and subagentId', () => {
  it('logs warn when encountering a truncated/malformed line', () => {
    const dir = join(tmpHome, 'subagents')
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${ID_A}.jsonl`)
    // Line 1: valid, line 2: malformed, line 3: valid
    const line1 = JSON.stringify({ id: 1, ts: new Date().toISOString(), event: { type: 'message', text: 'ok' } })
    const line3 = JSON.stringify({ id: 2, ts: new Date().toISOString(), event: { type: 'message', text: 'also ok' } })
    writeFileSync(filePath, `${line1}\n{malformed-json\n${line3}\n`, 'utf8')

    const warnSpy = vi.spyOn(console, 'warn')
    const result = readEventsAfter(ID_A, 0, 10)

    // Still return the 2 valid events
    expect(result.events).toHaveLength(2)
    // Warn must have been called for the malformed line
    const calls = warnSpy.mock.calls.flat().join(' ')
    expect(calls).toMatch(/malformed|warn|jsonl|line/i)
    warnSpy.mockRestore()
  })

  it('warn includes the subagentId so the caller can correlate', () => {
    const dir = join(tmpHome, 'subagents')
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, `${ID_A}.jsonl`)
    const validLine = JSON.stringify({ id: 1, ts: new Date().toISOString(), event: { type: 'message', text: 'ok' } })
    writeFileSync(filePath, `${validLine}\n{bad\n`, 'utf8')

    const warnSpy = vi.spyOn(console, 'warn')
    readEventsAfter(ID_A, 0, 10)

    const allArgs = warnSpy.mock.calls.flat().join(' ')
    // The subagentId or its prefix must appear in the warning
    expect(allArgs).toMatch(/11111111/)
    warnSpy.mockRestore()
  })
})

// ── L129: sweepIdle throttled (not every append) ──────────────────────────

describe('L129: sweepIdle is throttled, not called on every appendEvent', () => {
  it('sweep does NOT fire on the first appendEvent after an idle period (counter-gate)', () => {
    vi.useFakeTimers()

    // Insert idleId and advance past idle threshold
    const idleId = makeUUID(0xdead)
    appendEvent(idleId, { type: 'message', text: 'will-idle' })
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)

    // A single subsequent appendEvent should NOT trigger sweep (counter = 1, gate = 100)
    appendEvent(makeUUID(0x0001), { type: 'message', text: 'first-trigger' })

    // idleId still in hot cache → no disk fallback → no JSON.parse
    const parseSpy = vi.spyOn(JSON, 'parse')
    readEventsAfter(idleId, 0, 10)
    expect(parseSpy.mock.calls.length).toBe(0)
  })

  it('sweep fires eventually after enough appends (counter reaches gate threshold)', () => {
    vi.useFakeTimers()

    const idleId = makeUUID(0xfeed)
    appendEvent(idleId, { type: 'message', text: 'idle-entry' })
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)

    // Append 100 events for other agents to trigger sweep
    for (let i = 0; i < 100; i++) {
      appendEvent(makeUUID(i + 100), { type: 'message', text: `noise-${i}` })
    }

    // idleId should now be evicted → falls back to disk → JSON.parse called
    const parseSpy = vi.spyOn(JSON, 'parse')
    readEventsAfter(idleId, 0, 10)
    expect(parseSpy.mock.calls.length).toBeGreaterThan(0)
  })
})

// ── L151: terminal path clears _eventCounters ─────────────────────────────

describe('L151: terminal event removes _eventCounters entry (no unbounded growth)', () => {
  it('_eventCounters size decreases after terminal event is appended', () => {
    appendEvent(ID_A, { type: 'message', text: 'before' })
    appendEvent(ID_B, { type: 'message', text: 'other' })
    // Both in counter map
    const sizeBefore = _getCountersSizeForTest()
    expect(sizeBefore).toBe(2)

    // Terminal event for ID_A
    appendEvent(ID_A, { type: 'done', summary: 'done' })

    // ID_A counter must be removed
    const sizeAfter = _getCountersSizeForTest()
    expect(sizeAfter).toBe(1)
  })

  it('after terminal clears counter, next appendEvent re-seeds from disk correctly', () => {
    appendEvent(ID_A, { type: 'message', text: 'e1' }) // id=1
    appendEvent(ID_A, { type: 'done', summary: 'done' }) // id=2; counter cleared

    // Next append must re-seed from disk (last id=2) → id=3
    const next = appendEvent(ID_A, { type: 'message', text: 'e3' })
    expect(next.id).toBe(3)
  })
})

// ── L219: partial-cache gap detection ────────────────────────────────────
// NOTE: Brief says use >= but empirically > is correct. The >= change breaks
// hot-cache reads (every cache hit triggers disk read when cached[0].id=N and
// since=N-1 → N >= N → disk read, defeating cache). The > predicate correctly
// detects gaps (cached[0].id > since+1 means at least one event is missing).
// Keeping > with a regression test confirming gap detection works.

describe('L219: partial-cache gap detection falls back to disk when gap exists', () => {
  it('falls back to disk when cached entry is ahead of since (gap exists)', () => {
    // Write events 1 and 2 for ID_A, then evict from cache, re-seed with id=3
    appendEvent(ID_A, { type: 'message', text: 'e1' }) // id=1
    appendEvent(ID_A, { type: 'message', text: 'e2' }) // id=2

    // Overflow LRU to evict ID_A from cache
    for (let i = 0; i < HOT_EVENTS_CAP + 1; i++) {
      appendEvent(makeUUID(i + 10), { type: 'message', text: `noise-${i}` })
    }

    // Re-seed cache for ID_A with only id=3
    appendEvent(ID_A, { type: 'message', text: 'e3' }) // id=3

    // since=0, cached[0].id=3, since+1=1 → 3 > 1 → gap → disk read → [e1,e2,e3]
    const result = readEventsAfter(ID_A, 0, 10)
    expect(result.events).toHaveLength(3)
    expect((result.events[0]!.event as any).text).toBe('e1')
    expect((result.events[2]!.event as any).text).toBe('e3')
  })

  it('serves correct events from hot cache without needing disk fallback', () => {
    appendEvent(ID_A, { type: 'message', text: 'e1' }) // id=1 in cache
    appendEvent(ID_A, { type: 'message', text: 'e2' }) // id=2 in cache

    // No gap — cache is contiguous. Events should be served correctly.
    const result = readEventsAfter(ID_A, 0, 10)
    expect(result.events).toHaveLength(2)
    expect((result.events[0]!.event as any).text).toBe('e1')
    expect((result.events[1]!.event as any).text).toBe('e2')
  })
})

// ── L239: terminalReached only true when terminal in returned batch ────────

describe('L239: terminalReached is false when terminal event is past the pagination limit', () => {
  it('terminalReached is false when terminal exists on disk but is beyond limit', () => {
    for (let i = 1; i <= 5; i++) {
      appendEvent(ID_A, { type: 'message', text: `msg-${i}` })
    }
    appendEvent(ID_A, { type: 'done', summary: 'all done' }) // id=6

    // Read only first 3 events — terminal at id=6 not in batch
    const result = readEventsAfter(ID_A, 0, 3)
    expect(result.events).toHaveLength(3)
    expect(result.terminalReached).toBe(false)
  })

  it('terminalReached is true when terminal is within the returned batch', () => {
    for (let i = 1; i <= 3; i++) {
      appendEvent(ID_A, { type: 'message', text: `msg-${i}` })
    }
    appendEvent(ID_A, { type: 'done', summary: 'done' }) // id=4

    const result = readEventsAfter(ID_A, 0, 10)
    expect(result.terminalReached).toBe(true)
  })

  it('terminalReached is false when reading page 1 of 3 where terminal is on page 3', () => {
    appendEvent(ID_A, { type: 'message', text: 'a' }) // id=1
    appendEvent(ID_A, { type: 'message', text: 'b' }) // id=2
    appendEvent(ID_A, { type: 'done', summary: 'done' }) // id=3

    const result = readEventsAfter(ID_A, 0, 1)
    expect(result.events).toHaveLength(1)
    expect(result.terminalReached).toBe(false)
  })
})
