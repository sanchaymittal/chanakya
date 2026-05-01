/**
 * Tests for F-09 / B.3 fix: Session.isComplete() uses SQLite indexed probe
 * (thread_id, type) instead of JSONL re-read for cross-process task_complete.
 *
 * Same-instance fast path (_complete boolean from markComplete/append) stays
 * as the cheapest check; SQLite probe is the cross-process fallback.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { Session } from '../../src/runtime/session'
import { appendEvent, createRun, closeDb } from '../../src/memory/sqlite'
import fs from 'fs'
import path from 'path'

const EVENTS_DIR = '.chanakya/events'
const testRunIds: string[] = []

function createUniqueRunId(): string {
  const id = `cache-test-${Math.random().toString(36).substring(7)}`
  testRunIds.push(id)
  return id
}

beforeAll(() => {
  if (!fs.existsSync(EVENTS_DIR)) {
    fs.mkdirSync(EVENTS_DIR, { recursive: true })
  }
})

afterEach(() => {
  testRunIds.forEach(id => {
    const file = path.join(EVENTS_DIR, `${id}.jsonl`)
    if (fs.existsSync(file)) fs.unlinkSync(file)
  })
  closeDb()
})

describe('Session isComplete() — same-process caching', () => {
  it('returns true immediately after append("task_complete") without calling events()', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')

    // Spy on events() BEFORE triggering append — we want to verify zero calls after.
    const eventsSpy = vi.spyOn(session, 'events')

    // Trigger the in-process cache via append
    session.append('task_complete', { taskId: 'task-1', summary: 'all good' })

    // Reset the spy count after append (append itself may call other internals;
    // we care about isComplete() not triggering events())
    eventsSpy.mockClear()

    const result = session.isComplete()

    expect(result).toBe(true)
    // events() must NOT have been called — isComplete() returned early from cache
    expect(eventsSpy).not.toHaveBeenCalled()
  })

  it('captures summary from append("task_complete") payload', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')

    session.append('task_complete', { taskId: 'task-1', summary: 'my summary text' })

    expect(session.isComplete()).toBe(true)
    expect(session.completionSummary).toBe('my summary text')
  })

  it('isComplete() is false before any append', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')
    expect(session.isComplete()).toBe(false)
  })

  it('non-task_complete appends do not set _complete', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')
    session.append('agent_started', { agent: 'fake', ts: new Date().toISOString() })
    session.append('tool_call', { tool: 'write_file' })
    expect(session.isComplete()).toBe(false)
  })
})

describe('Session isComplete() — cross-process SQLite probe', () => {
  it('detects task_complete written directly to SQLite by another process without JSONL re-read', () => {
    const runId = createUniqueRunId()
    const taskId = 'task-cross'

    // Simulate another process writing the event via SQLite (no in-memory Session).
    // appendEvent writes to events(thread_id, type) — picked up by getTaskCompletePayload.
    createRun(runId, 'cross-process test intent')
    appendEvent(runId, 'task_complete', { taskId, summary: 'cross-proc done' }, taskId)

    // Fresh Session instance — _complete starts false, must use SQLite probe
    const session = new Session(runId, taskId)

    // Spy on events() to verify JSONL re-read is NOT called
    const eventsSpy = vi.spyOn(session, 'events')

    const result = session.isComplete()

    expect(result).toBe(true)
    expect(session.completionSummary).toBe('cross-proc done')
    // Confirm the SQLite path was used, not the JSONL fallback
    expect(eventsSpy).not.toHaveBeenCalled()
  })

  it('SQLite probe caches result: second isComplete() call also skips events()', () => {
    const runId = createUniqueRunId()
    const taskId = 'task-cache'

    createRun(runId, 'cache test intent')
    appendEvent(runId, 'task_complete', { taskId, summary: 'cached' }, taskId)

    const session = new Session(runId, taskId)
    // First call populates _complete via SQLite
    expect(session.isComplete()).toBe(true)

    const eventsSpy = vi.spyOn(session, 'events')
    // Second call should hit the _complete fast-path, no SQLite or JSONL
    expect(session.isComplete()).toBe(true)
    expect(eventsSpy).not.toHaveBeenCalled()
  })

  it('fresh Session with no SQLite row returns false', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')
    // No event written — isComplete() should return false without throwing
    expect(session.isComplete()).toBe(false)
  })
})
