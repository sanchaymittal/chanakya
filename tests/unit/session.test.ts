import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { Session } from '../../src/runtime/session'
import fs from 'fs'
import path from 'path'

const EVENTS_DIR = '.chanakya/events'

beforeAll(() => {
  if (!fs.existsSync(EVENTS_DIR)) {
    fs.mkdirSync(EVENTS_DIR, { recursive: true })
  }
})

afterEach(() => {
  // Clean up files created by tests
  const filesToDelete = [
    path.join(EVENTS_DIR, 'run-append.jsonl'),
    path.join(EVENTS_DIR, 'run-events.jsonl'),
    path.join(EVENTS_DIR, 'run-fail-evt.jsonl'),
    path.join(EVENTS_DIR, 'run-fail.jsonl'),
    path.join(EVENTS_DIR, 'run-ok.jsonl'),
  ]
  filesToDelete.forEach(file => {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file)
    }
  })
})

describe('Session', () => {
  it('starts incomplete', () => {
    const s = new Session('run-1', 'task-1')
    expect(s.isComplete()).toBe(false)
  })

  it('markComplete sets flag and summary', () => {
    const s = new Session('run-1', 'task-1')
    s.markComplete('all done')
    expect(s.isComplete()).toBe(true)
    expect(s.completionSummary).toBe('all done')
  })

  it('append writes a JSONL event to .chanakya/events/<runId>.jsonl', () => {
    const s = new Session('run-append', 'task-1')
    s.append('test_event', { foo: 'bar' })
    const file = path.resolve('.chanakya/events/run-append.jsonl')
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
    const s = new Session('run-events', 'task-1')
    s.append('evt_a', { x: 1 })
    s.append('evt_b', { x: 2 })
    const evts = s.events()
    expect(evts.length).toBeGreaterThanOrEqual(2)
    const types = evts.map(e => e.type)
    expect(types).toContain('evt_a')
    expect(types).toContain('evt_b')
  })

  it('markFailed sets isFailed=true and stores reason', () => {
    const s = new Session('run-fail', 'task-fail')
    s.markFailed('agent crashed')
    expect(s.isComplete()).toBe(true)
    expect(s.isFailed()).toBe(true)
    expect(s.failureReason).toBe('agent crashed')
  })

  it('markComplete does not set isFailed', () => {
    const s = new Session('run-ok', 'task-ok')
    s.markComplete('all done')
    expect(s.isFailed()).toBe(false)
    expect(s.failureReason).toBe('')
  })

  it('markFailed appends task_failed event to JSONL', () => {
    const s = new Session('run-fail-evt', 'task-1')
    s.markFailed('boom')
    const evts = s.events()
    const failEvt = evts.find(e => e.type === 'task_failed')
    expect(failEvt).toBeDefined()
    expect((failEvt!.payload as { reason: string }).reason).toBe('boom')
  })
})
