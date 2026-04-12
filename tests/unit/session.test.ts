import { describe, it, expect } from 'vitest'
import { Session } from '../../src/runtime/session'
import fs from 'fs'
import path from 'path'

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
})
