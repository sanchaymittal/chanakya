/**
 * Tests for F-09 fix: Session caches task_complete in append() so isComplete()
 * does not re-read the JSONL file on every poll.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { Session } from '../../src/runtime/session'
import { closeDb } from '../../src/memory/sqlite'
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

describe('Session isComplete() — cross-process fallthrough', () => {
  it('detects task_complete written directly to JSONL by another process', () => {
    const runId = createUniqueRunId()
    const taskId = 'task-cross'

    // Simulate another process writing the event directly to JSONL (no in-memory Session)
    const dir = EVENTS_DIR
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${runId}.jsonl`)
    const event = {
      runId,
      threadId: taskId,
      taskId,
      type: 'task_complete',
      payload: { taskId, summary: 'cross-proc done' },
      ts: new Date().toISOString(),
      schema_version: 1,
    }
    fs.writeFileSync(file, JSON.stringify(event) + '\n', 'utf8')

    // Fresh Session instance — _complete starts false, must fall through to events() read
    const session = new Session(runId, taskId)
    expect(session.isComplete()).toBe(true)
    expect(session.completionSummary).toBe('cross-proc done')
  })

  it('fresh Session with no JSONL file returns false', () => {
    const runId = createUniqueRunId()
    const session = new Session(runId, 'task-1')
    // No file written — isComplete() should return false without throwing
    expect(session.isComplete()).toBe(false)
  })
})
