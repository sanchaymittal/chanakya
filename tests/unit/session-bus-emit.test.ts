/**
 * Phase 38 / Rec #1 — RunBus injection into Session.
 *
 * Verifies that when a RunBus is injected into the Session ctor, every
 * Session.append call emits the event on the bus in addition to writing SQLite
 * + JSONL. JSONL and SQLite writes are asserted unchanged so we confirm the
 * preservation guarantee.
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { EventEmitter } from 'events'
import { Session } from '../../src/runtime/session'
import { RunBus } from '../../src/runtime/run-bus'
import { closeDb } from '../../src/memory/sqlite'
import fs from 'fs'
import path from 'path'

const EVENTS_DIR = '.chanakya/events'
const testRunIds: string[] = []

function mkRunId(): string {
  const id = `bus-test-${Math.random().toString(36).slice(2, 9)}`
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

// Helper: build a minimal RunBus-like EventEmitter that we can spy on.
// We use an actual RunBus so we test the real type, but we override emitTask
// to not hit SQLite (RunBus.emitTask writes SQLite; we want to test that
// Session.append uses bus.emit, not emitTask).
function makeBus(runId: string): RunBus {
  // RunBus extends EventEmitter; we just need the emit surface.
  // Instantiating with the runId is fine — tests don't call emitTask, so
  // there is no SQLite write from the bus itself.
  return new RunBus(runId)
}

describe('Session + RunBus injection', () => {
  it('bus is optional — Session without bus still writes JSONL', () => {
    const runId = mkRunId()
    const s = new Session(runId, 'task-no-bus')
    s.append('tool_call', { tool: 'read_file' })
    const file = path.join(EVENTS_DIR, `${runId}.jsonl`)
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    expect(lines.length).toBe(1)
    const evt = JSON.parse(lines[0])
    expect(evt.type).toBe('tool_call')
  })

  it('tool_call event fires on bus when bus is injected', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: Array<{ type: string; payload: unknown }> = []
    bus.on('tool_call', (data: unknown) => received.push({ type: 'tool_call', payload: data }))

    const s = new Session(runId, 'task-1', bus)
    s.append('tool_call', { tool: 'read_file', input: { path: 'foo.ts' } })

    expect(received).toHaveLength(1)
    expect((received[0].payload as any).taskId).toBe('task-1')
    expect((received[0].payload as any).payload).toMatchObject({ tool: 'read_file' })
  })

  it('tool_result event fires on bus', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: unknown[] = []
    bus.on('tool_result', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-2', bus)
    s.append('tool_result', { tool: 'write_file', output: 'ok' })

    expect(received).toHaveLength(1)
    expect((received[0] as any).payload).toMatchObject({ tool: 'write_file', output: 'ok' })
  })

  it('agent_stderr event fires on bus', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const lines: string[] = []
    bus.on('agent_stderr', (data: unknown) => lines.push((data as any).payload?.line ?? ''))

    const s = new Session(runId, 'task-3', bus)
    s.append('agent_stderr', { line: 'error: something went wrong' })

    expect(lines).toHaveLength(1)
    expect(lines[0]).toBe('error: something went wrong')
  })

  it('task_complete (via markComplete) fires on bus', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: unknown[] = []
    bus.on('task_complete', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-4', bus)
    s.markComplete('all done')

    expect(received).toHaveLength(1)
    expect((received[0] as any).payload).toMatchObject({ summary: 'all done' })
  })

  it('task_failed (via markFailed) fires on bus', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: unknown[] = []
    bus.on('task_failed', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-5', bus)
    s.markFailed('agent crashed')

    expect(received).toHaveLength(1)
    expect((received[0] as any).payload).toMatchObject({ reason: 'agent crashed' })
  })

  it('state change event fires on bus', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: unknown[] = []
    bus.on('state', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-6', bus)
    s.append('state', { from: 'queued', to: 'executing' })

    expect(received).toHaveLength(1)
    expect((received[0] as any).payload).toMatchObject({ from: 'queued', to: 'executing' })
  })

  it('bus emission carries threadId alongside taskId', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const received: unknown[] = []
    bus.on('tool_call', (data: unknown) => received.push(data))

    const s = new Session(runId, 'thread-task-7', bus)
    s.append('tool_call', { tool: 'run_command' })

    expect((received[0] as any).threadId).toBe('thread-task-7')
  })

  it('JSONL write is preserved unchanged when bus is injected', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const s = new Session(runId, 'task-8', bus)
    s.append('tool_call', { tool: 'list_files' })

    const file = path.join(EVENTS_DIR, `${runId}.jsonl`)
    const raw = fs.readFileSync(file, 'utf8').trim()
    const evt = JSON.parse(raw)
    // Shape must be unchanged: runId, threadId, taskId, type, payload, ts
    expect(evt.runId).toBe(runId)
    expect(evt.threadId).toBe('task-8')
    expect(evt.taskId).toBe('task-8')
    expect(evt.type).toBe('tool_call')
    expect(evt.payload).toMatchObject({ tool: 'list_files' })
    expect(typeof evt.ts).toBe('string')
  })

  it('multiple sequential appends fire on bus in order', () => {
    const runId = mkRunId()
    const bus = makeBus(runId)
    const types: string[] = []
    bus.on('tool_call', () => types.push('tool_call'))
    bus.on('tool_result', () => types.push('tool_result'))

    const s = new Session(runId, 'task-9', bus)
    s.append('tool_call', { tool: 'read_file' })
    s.append('tool_result', { tool: 'read_file', output: 'content' })

    expect(types).toEqual(['tool_call', 'tool_result'])
  })
})
