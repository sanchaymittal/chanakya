import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { closeDb, createRun, getRunEvents } from '../../src/memory/sqlite'
import fs from 'fs'
import path from 'path'

afterAll(() => {
  closeDb()
  const dbPath = path.resolve('.chanakya/db/chanakya.db')
  if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath)
  }
})

describe('RunBus', () => {
  let runId: string

  beforeEach(() => {
    runId = uuidv4()
    createRun(runId, 'test-intent')
  })

  it('emitTask fires an event on the EventEmitter', async () => {
    const bus = new RunBus(runId)
    const received: string[] = []
    bus.on('task:ready', (taskId: string) => received.push(taskId))
    bus.emitTask('task:ready', 'task-123')
    expect(received).toContain('task-123')
  })

  it('emitTask passes payload to listeners', async () => {
    const bus = new RunBus(runId)
    let capturedPayload: Record<string, unknown> | undefined
    bus.on('task:complete', (_taskId: string, payload: Record<string, unknown>) => {
      capturedPayload = payload
    })
    bus.emitTask('task:complete', 'task-456', { diff: '+ hello', summary: 'done' })
    expect(capturedPayload?.diff).toBe('+ hello')
    expect(capturedPayload?.summary).toBe('done')
  })

  it('runId is accessible on the instance', () => {
    const bus = new RunBus(runId)
    expect(bus.runId).toBe(runId)
  })

  it('multiple listeners receive the same event', () => {
    const bus = new RunBus(runId)
    const a: string[] = []
    const b: string[] = []
    bus.on('task:running', (taskId: string) => a.push(taskId))
    bus.on('task:running', (taskId: string) => b.push(taskId))
    bus.emitTask('task:running', 'task-789')
    expect(a).toContain('task-789')
    expect(b).toContain('task-789')
  })

  it('emitTask persists event to SQLite before firing', () => {
    const bus = new RunBus(runId)
    const taskId = 'task-persist-123'
    const payload = { diff: '+ hello world', summary: 'test event' }

    bus.emitTask('task:complete', taskId, payload)

    // Query the most recent event for this run
    const events = getRunEvents(runId, 1)
    expect(events.length).toBeGreaterThan(0)

    const latestEvent = events[0]
    expect(latestEvent.run_id).toBe(runId)
    expect(latestEvent.type).toBe('task:complete')

    // Verify the payload contains taskId and original payload
    const payloadObj = JSON.parse(latestEvent.payload)
    expect(payloadObj.taskId).toBe(taskId)
    expect(payloadObj.diff).toBe('+ hello world')
    expect(payloadObj.summary).toBe('test event')
  })
})
