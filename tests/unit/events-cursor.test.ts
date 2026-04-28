/**
 * Phase 38 / Rec #4 — getEventsSince cursor API + SSE replay-on-reconnect.
 *
 * Covers:
 *  - getEventsSince(runId) returns all events for that run, ordered by id ASC
 *  - getEventsSince(runId, sinceId) returns only events with id > sinceId
 *  - Cross-run isolation: getEventsSince(runA) does NOT return runB events
 *  - SSE ?since=<id>: replays past events then streams live (order + no duplicates at boundary)
 */
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {
  appendEvent,
  getEventsSince,
  closeDb,
  createRun,
} from '../../src/memory/sqlite'
import { ObserverServer } from '../../src/runtime/observer-server'
import { RunBus } from '../../src/runtime/run-bus'
import { Session } from '../../src/runtime/session'
import type { RunState, TaskNode } from '../../src/types/task'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let _runCounter = 0
function mkRunId(label: string): string {
  return `cursor-${label}-${++_runCounter}-${Date.now()}`
}

function makeNode(overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    taskId: 'task-1',
    name: 'root',
    spec: { name: 'root', intent: 'do work' },
    dependsOn: [],
    status: 'running',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  }
}

const createdRunDirs: string[] = []
const servers: ObserverServer[] = []

async function startServer(runId: string, bus?: RunBus): Promise<ObserverServer> {
  createdRunDirs.push(runId)
  const server = new ObserverServer(
    runId,
    () => ({ status: 'running' as RunState, tasks: [], threads: [] }),
    bus
  )
  servers.push(server)
  await server.start()
  return server
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  // Ensure CHANAKYA_EVENTS_DIR is writable for Session tests
  const dir = '.chanakya/events'
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
})

afterEach(async () => {
  for (const s of servers) {
    await s.stop().catch(() => {})
  }
  servers.length = 0

  for (const runId of createdRunDirs) {
    const fullPath = path.join(process.cwd(), '.chanakya', 'runs', runId)
    if (fs.existsSync(fullPath)) {
      fs.rmSync(fullPath, { recursive: true, force: true })
    }
  }
  createdRunDirs.length = 0
})

afterAll(() => {
  closeDb()
})

// ---------------------------------------------------------------------------
// getEventsSince unit tests
// ---------------------------------------------------------------------------

describe('getEventsSince', () => {
  it('returns all events for a run ordered by id ASC (no sinceId)', () => {
    const runId = mkRunId('all')
    createRun(runId, 'test-intent')

    const id1 = appendEvent(runId, 'tool_call', { tool: 'read_file' })
    const id2 = appendEvent(runId, 'tool_result', { tool: 'read_file', output: 'ok' })
    const id3 = appendEvent(runId, 'task_complete', { summary: 'done' })

    // All three ids should be positive and returned
    expect(id1).toBeGreaterThan(0)
    expect(id2).toBeGreaterThan(id1)
    expect(id3).toBeGreaterThan(id2)

    const events = getEventsSince(runId)
    expect(events.length).toBeGreaterThanOrEqual(3)

    const ourEvents = events.filter(e => [id1, id2, id3].includes(e.id))
    expect(ourEvents).toHaveLength(3)

    // Verify ascending order
    for (let i = 1; i < ourEvents.length; i++) {
      expect(ourEvents[i].id).toBeGreaterThan(ourEvents[i - 1].id)
    }
  })

  it('returns only events with id > sinceId', () => {
    const runId = mkRunId('cursor')
    createRun(runId, 'test-intent')

    const id1 = appendEvent(runId, 'tool_call', { tool: 'a' })
    const id2 = appendEvent(runId, 'tool_call', { tool: 'b' })
    const id3 = appendEvent(runId, 'tool_call', { tool: 'c' })

    const after1 = getEventsSince(runId, id1)
    const ids = after1.map(e => e.id)
    expect(ids).not.toContain(id1)
    expect(ids).toContain(id2)
    expect(ids).toContain(id3)

    const after3 = getEventsSince(runId, id3)
    expect(after3.filter(e => e.run_id === runId)).toHaveLength(0)
  })

  it('cross-run isolation: getEventsSince(runA) does not return runB events', () => {
    const runA = mkRunId('cross-a')
    const runB = mkRunId('cross-b')
    createRun(runA, 'intent-a')
    createRun(runB, 'intent-b')

    appendEvent(runA, 'tool_call', { run: 'A' })
    appendEvent(runB, 'tool_call', { run: 'B' })
    appendEvent(runA, 'task_complete', { run: 'A' })

    const eventsA = getEventsSince(runA)
    const eventsB = getEventsSince(runB)

    expect(eventsA.every(e => e.run_id === runA)).toBe(true)
    expect(eventsB.every(e => e.run_id === runB)).toBe(true)

    expect(eventsA).toHaveLength(2)
    expect(eventsB).toHaveLength(1)
  })

  it('returns events with correct fields (id, run_id, type, payload, ts)', () => {
    const runId = mkRunId('fields')
    createRun(runId, 'test-intent')

    const id = appendEvent(runId, 'state:change', { from: 'queued', to: 'executing' }, 'thread-1')
    const events = getEventsSince(runId)
    const row = events.find(e => e.id === id)!

    expect(row).toBeDefined()
    expect(row.id).toBe(id)
    expect(row.run_id).toBe(runId)
    expect(row.type).toBe('state:change')
    expect(row.thread_id).toBe('thread-1')
    expect(JSON.parse(row.payload)).toMatchObject({ from: 'queued', to: 'executing' })
    expect(typeof row.ts).toBe('string')
  })

  it('sinceId=0 is equivalent to no sinceId (returns all events)', () => {
    const runId = mkRunId('zero')
    createRun(runId, 'test-intent')
    appendEvent(runId, 'tool_call', { x: 1 })
    appendEvent(runId, 'tool_call', { x: 2 })

    const withZero = getEventsSince(runId, 0)
    const withNone = getEventsSince(runId)
    expect(withZero.length).toBe(withNone.length)
    expect(withZero.map(e => e.id)).toEqual(withNone.map(e => e.id))
  })
})

// ---------------------------------------------------------------------------
// appendEvent returns id
// ---------------------------------------------------------------------------

describe('appendEvent return value', () => {
  it('returns a positive autoincrement id', () => {
    const runId = mkRunId('retval')
    createRun(runId, 'intent')
    const id1 = appendEvent(runId, 'a', {})
    const id2 = appendEvent(runId, 'b', {})
    expect(id1).toBeGreaterThan(0)
    expect(id2).toBeGreaterThan(id1)
  })

  it('Session.append id is included in bus emit payload', () => {
    const runId = mkRunId('session-id')
    createRun(runId, 'intent')
    const bus = new RunBus(runId)
    const received: Array<Record<string, unknown>> = []
    bus.on('tool_call', (data: unknown) => received.push(data as Record<string, unknown>))

    const session = new Session(runId, 'task-x', bus)
    session.append('tool_call', { tool: 'read_file' })

    expect(received).toHaveLength(1)
    expect(typeof received[0].id).toBe('number')
    expect((received[0].id as number)).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// SSE ?since=<id> replay-then-live
// ---------------------------------------------------------------------------

describe('ObserverServer SSE ?since=<id>', () => {
  it('replays all events since sinceId before streaming live events', async () => {
    const runId = mkRunId('sse-replay')
    createRun(runId, 'intent')

    // Write some historical events before the client connects
    const id1 = appendEvent(runId, 'tool_call', { tool: 'a' })
    const id2 = appendEvent(runId, 'tool_call', { tool: 'b' })

    const bus = new RunBus(runId)
    const server = await startServer(runId, bus)

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events?since=${id1}`, { signal: controller.signal })
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    // Collect lines until we see 2 replayed events + 1 live event
    let text = ''
    const collectUntil = async (targetCount: number) => {
      let dataCount = 0
      while (dataCount < targetCount) {
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        dataCount = text.split('\n').filter(l => l.startsWith('data:')).length
      }
    }

    // Wait a beat for replay to flush, then emit a live event
    await new Promise(r => setTimeout(r, 30))
    bus.emit('live_event', { tool: 'c' })

    await collectUntil(2)
    controller.abort()

    const dataLines = text.split('\n').filter(l => l.startsWith('data:'))
    expect(dataLines.length).toBeGreaterThanOrEqual(1)

    // The first replayed event should be id2 (since=id1 → id > id1)
    const firstParsed = JSON.parse(dataLines[0].slice('data:'.length).trim())
    expect(firstParsed.replayed).toBe(true)
    expect(firstParsed.args[0].id).toBe(id2)
  })

  it('no duplicates at the replay/live boundary', async () => {
    const runId = mkRunId('sse-dedup')
    createRun(runId, 'intent')

    // Write historical events
    const id1 = appendEvent(runId, 'tool_call', { tool: 'pre1' })
    const id2 = appendEvent(runId, 'tool_call', { tool: 'pre2' })

    const bus = new RunBus(runId)
    const server = await startServer(runId, bus)

    const controller = new AbortController()
    // Connect with since=0 → should replay id1 + id2
    const res = await fetch(`${server.url}/events?since=0`, { signal: controller.signal })
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    let text = ''
    const readSome = async () => {
      // Read for 100ms
      const deadline = Date.now() + 150
      while (Date.now() < deadline) {
        const result = await Promise.race([
          reader.read(),
          new Promise<{ done: boolean; value: undefined }>(r => setTimeout(() => r({ done: false, value: undefined }), 50)),
        ])
        if (result.done) break
        if (result.value) {
          text += decoder.decode(result.value, { stream: true })
        }
      }
    }

    await new Promise(r => setTimeout(r, 20))
    await readSome()
    controller.abort()

    const dataLines = text.split('\n').filter(l => l.startsWith('data:'))
    const parsedEvents = dataLines.map(l => JSON.parse(l.slice('data:'.length).trim()))

    // Collect all event ids that appear in the stream
    const replayedIds = parsedEvents
      .filter(e => e.replayed)
      .map(e => e.args?.[0]?.id)
      .filter((id): id is number => typeof id === 'number')

    // No id should appear twice
    const uniqueIds = new Set(replayedIds)
    expect(uniqueIds.size).toBe(replayedIds.length)

    // Both pre-written events should appear exactly once
    expect(replayedIds).toContain(id1)
    expect(replayedIds).toContain(id2)
  })

  it('events are in id-ascending order in replay', async () => {
    const runId = mkRunId('sse-order')
    createRun(runId, 'intent')

    const ids: number[] = []
    for (let i = 0; i < 5; i++) {
      ids.push(appendEvent(runId, 'step', { i }))
    }

    const bus = new RunBus(runId)
    const server = await startServer(runId, bus)

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events?since=0`, { signal: controller.signal })
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    let text = ''
    const readUntil = async (n: number) => {
      while (text.split('\n').filter(l => l.startsWith('data:')).length < n) {
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
      }
    }

    await new Promise(r => setTimeout(r, 20))
    await readUntil(5)
    controller.abort()

    const dataLines = text.split('\n').filter(l => l.startsWith('data:'))
    const replayedIds = dataLines
      .map(l => JSON.parse(l.slice('data:'.length).trim()))
      .filter(e => e.replayed)
      .map(e => e.args?.[0]?.id as number)

    // Should be strictly ascending
    for (let i = 1; i < replayedIds.length; i++) {
      expect(replayedIds[i]).toBeGreaterThan(replayedIds[i - 1])
    }
  })

  it('without ?since param behaves as live-only (no replay)', async () => {
    const runId = mkRunId('sse-noreplay')
    createRun(runId, 'intent')

    // Write historical events
    appendEvent(runId, 'old_event', { before: true })

    const bus = new RunBus(runId)
    const server = await startServer(runId, bus)

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events`, { signal: controller.signal })
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    let text = ''
    const readPromise = (async () => {
      const { done, value } = await reader.read()
      if (!done && value) text += decoder.decode(value, { stream: true })
    })()

    await new Promise(r => setTimeout(r, 20))
    bus.emit('live_only', { fresh: true })
    await readPromise
    controller.abort()

    // Should not have any replayed=true events
    const dataLines = text.split('\n').filter(l => l.startsWith('data:'))
    const hasReplayed = dataLines.some(l => {
      try { return JSON.parse(l.slice('data:'.length).trim()).replayed === true } catch { return false }
    })
    expect(hasReplayed).toBe(false)
  })
})
