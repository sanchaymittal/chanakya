import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'vitest'
import { Session } from '../../src/runtime/session'
import type { RunCompletePayload } from '../../src/runtime/session'
import { closeDb } from '../../src/memory/sqlite'
import fs from 'fs'
import path from 'path'

const EVENTS_DIR = '.chanakya/events'
let testRunIds: string[] = []

function createUniqueRunId(): string {
  const id = `test-${Math.random().toString(36).substring(7)}`
  testRunIds.push(id)
  return id
}

beforeAll(() => {
  if (!fs.existsSync(EVENTS_DIR)) {
    fs.mkdirSync(EVENTS_DIR, { recursive: true })
  }
})

beforeEach(() => {
  testRunIds = []
})

afterEach(() => {
  // Clean up files created by tests
  testRunIds.forEach(id => {
    const file = path.join(EVENTS_DIR, `${id}.jsonl`)
    if (fs.existsSync(file)) {
      fs.unlinkSync(file)
    }
  })
  closeDb()
})

describe('Session', () => {
  it('starts incomplete', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    expect(s.isComplete()).toBe(false)
  })

  it('markComplete sets flag and summary', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.markComplete('all done')
    expect(s.isComplete()).toBe(true)
    expect(s.completionSummary).toBe('all done')
  })

  it('append writes a JSONL event to .chanakya/events/<runId>.jsonl', () => {
    const runId = createUniqueRunId()
    const s = new Session(runId, 'task-1')
    s.append('test_event', { foo: 'bar' })
    const file = path.resolve(EVENTS_DIR, `${runId}.jsonl`)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    const last = JSON.parse(lines[lines.length - 1])
    expect(last.type).toBe('test_event')
    expect(last.threadId).toBe('task-1')
    expect((last.payload as { foo: string }).foo).toBe('bar')
  })

  it('sessionId is runId:taskId', () => {
    const s = new Session('r1', 't1')
    expect(s.sessionId).toBe('r1:t1')
  })

  it('events() returns all events for this runId', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.append('evt_a', { x: 1 })
    s.append('evt_b', { x: 2 })
    const evts = s.events()
    expect(evts.length).toBeGreaterThanOrEqual(2)
    const types = evts.map(e => e.type)
    expect(types).toContain('evt_a')
    expect(types).toContain('evt_b')
  })

  it('markFailed sets isFailed=true and stores reason', () => {
    const s = new Session(createUniqueRunId(), 'task-fail')
    s.markFailed('agent crashed')
    expect(s.isComplete()).toBe(true)
    expect(s.isFailed()).toBe(true)
    expect(s.failureReason).toBe('agent crashed')
  })

  it('markComplete does not set isFailed', () => {
    const s = new Session(createUniqueRunId(), 'task-ok')
    s.markComplete('all done')
    expect(s.isFailed()).toBe(false)
    expect(s.failureReason).toBe('')
  })

  it('markFailed appends task_failed event to JSONL', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.markFailed('boom')
    const evts = s.events()
    const failEvt = evts.find(e => e.type === 'task_failed')
    expect(failEvt).toBeDefined()
    expect((failEvt!.payload as { reason: string }).reason).toBe('boom')
  })

  it('markComplete is idempotent — second call writes no extra task_complete event', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.markComplete('first')
    s.markComplete('second')
    const evts = s.events()
    const completeEvts = evts.filter(e => e.type === 'task_complete')
    expect(completeEvts.length).toBe(1)
    expect((completeEvts[0]!.payload as { summary: string }).summary).toBe('first')
  })

  it('markFailed after markComplete is a no-op (terminal-once semantics)', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.markComplete('done')
    s.markFailed('would-be-error')
    const evts = s.events()
    expect(evts.filter(e => e.type === 'task_complete').length).toBe(1)
    expect(evts.filter(e => e.type === 'task_failed').length).toBe(0)
    expect(s.isFailed()).toBe(false)
  })

  it('markComplete after markFailed is a no-op (terminal-once semantics)', () => {
    const s = new Session(createUniqueRunId(), 'task-1')
    s.markFailed('boom')
    s.markComplete('would-be-success')
    const evts = s.events()
    expect(evts.filter(e => e.type === 'task_failed').length).toBe(1)
    expect(evts.filter(e => e.type === 'task_complete').length).toBe(0)
    expect(s.isFailed()).toBe(true)
  })

  it('run_complete event round-trips exit_code and signal through session storage', () => {
    const runId = createUniqueRunId()
    const s = new Session(runId, 'task-1')
    const payload: RunCompletePayload = { status: 'failure', exit_code: 7, signal: 'SIGTERM', ts: new Date().toISOString() }
    s.append('run_complete', payload)
    const evts = s.events()
    const rcEvt = evts.find(e => e.type === 'run_complete')
    expect(rcEvt).toBeDefined()
    const rc = rcEvt!.payload as RunCompletePayload
    expect(rc.status).toBe('failure')
    expect(rc.exit_code).toBe(7)
    expect(rc.signal).toBe('SIGTERM')
  })

  it('run_complete event with null exit_code and null signal round-trips correctly', () => {
    const runId = createUniqueRunId()
    const s = new Session(runId, 'task-1')
    const payload: RunCompletePayload = { status: 'success', exit_code: 0, signal: null, ts: new Date().toISOString() }
    s.append('run_complete', payload)
    const evts = s.events()
    const rcEvt = evts.find(e => e.type === 'run_complete')
    expect(rcEvt).toBeDefined()
    const rc = rcEvt!.payload as RunCompletePayload
    expect(rc.status).toBe('success')
    expect(rc.exit_code).toBe(0)
    expect(rc.signal).toBeNull()
  })
})

