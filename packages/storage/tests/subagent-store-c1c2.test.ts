import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HOT_EVENTS_CAP,
  _resetForTests,
  appendEvent,
  readEventsAfter,
} from '../../src/subagent-store.js'

/** Generate a deterministic valid UUID v4 from an integer. */
function makeUUID(n: number): string {
  const hex = n.toString(16).padStart(8, '0')
  return `${hex}-0000-4000-8000-000000000000`
}

let tmpHome: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-c1c2-'))
  process.env.CNK_HOME = tmpHome
  _resetForTests()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('C1: agent_init_failed is terminal', () => {
  it('terminalReached is true after agent_init_failed event', () => {
    const id = makeUUID(1)
    appendEvent(id, { type: 'agent_init_failed', reason: 'adapter failed to start' })
    // terminal → cache evicted; readEventsAfter falls back to JSONL and detects terminal
    const result = readEventsAfter(id, 0, 10)
    expect(result.terminalReached).toBe(true)
    expect(result.events).toHaveLength(1)
    expect(result.events[0]!.event.type).toBe('agent_init_failed')
  })
})

describe('C2: _hotEvents LRU cap evicts oldest', () => {
  it('evicts oldest entries when HOT_EVENTS_CAP is exceeded', () => {
    // Insert HOT_EVENTS_CAP + 5 distinct subagent entries, one event each
    const ids: string[] = []
    for (let i = 1; i <= HOT_EVENTS_CAP + 5; i++) {
      ids.push(makeUUID(i))
    }
    for (const id of ids) {
      appendEvent(id, { type: 'message', text: 'hello' })
    }

    // The first 5 entries (oldest) should have been evicted from hot cache.
    // Verify by spying on JSON.parse: evicted entries fall back to JSONL → parse called.
    const parseSpy = vi.spyOn(JSON, 'parse')

    for (let i = 0; i < 5; i++) {
      readEventsAfter(ids[i]!, 0, 10)
    }
    const parseCallsForEvicted = parseSpy.mock.calls.length
    expect(parseCallsForEvicted).toBeGreaterThan(0)

    // The newest HOT_EVENTS_CAP entries should still be in hot cache (no JSON.parse).
    const parseCallsBefore = parseSpy.mock.calls.length
    for (let i = 5; i < ids.length; i++) {
      readEventsAfter(ids[i]!, 0, 10)
    }
    expect(parseSpy.mock.calls.length).toBe(parseCallsBefore)
  })

  it('sweep evicts idle un-aborter entries', () => {
    vi.useFakeTimers()

    const idA = makeUUID(200)
    appendEvent(idA, { type: 'message', text: 'inserted before idle period' })

    // Advance time past 10-minute idle threshold
    vi.advanceTimersByTime(10 * 60 * 1000 + 1)

    // Insert another entry — triggers sweepIdle() inside cacheEvent → idA evicted
    const idB = makeUUID(201)
    appendEvent(idB, { type: 'message', text: 'triggers sweep' })

    // idA should now be absent from hot cache → JSONL fallback → JSON.parse called
    const parseSpy = vi.spyOn(JSON, 'parse')
    readEventsAfter(idA, 0, 10)
    expect(parseSpy.mock.calls.length).toBeGreaterThan(0)

    // idB was just inserted and hasn't been idle → still in hot cache → no JSON.parse
    const parseCallsBefore = parseSpy.mock.calls.length
    readEventsAfter(idB, 0, 10)
    expect(parseSpy.mock.calls.length).toBe(parseCallsBefore)
  })
})
