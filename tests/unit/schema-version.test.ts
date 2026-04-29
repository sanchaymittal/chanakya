/**
 * Phase 38 / Rec #7 — schema_version on event payloads.
 *
 * Verifies that schema_version = 1 is present on:
 *   1. JSONL output (SessionEvent envelope)
 *   2. SQL events table (EventRow round-trip via getEventsSince)
 *   3. RunBus live emit envelope
 *   4. SSE-streamed events (live path)
 *   5. SSE-replayed events (replay path via getEventsSince)
 */
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { Session } from '../../src/runtime/session'
import { RunBus } from '../../src/runtime/run-bus'
import { ObserverServer } from '../../src/runtime/observer-server'
import { appendEvent, getEventsSince, CURRENT_SCHEMA_VERSION, closeDb, createRun } from '../../src/memory/sqlite'

const EVENTS_DIR = '.chanakya/events'
const testRunIds: string[] = []
const createdRunDirs: string[] = []

function mkRunId(): string {
  const id = `sv-test-${Math.random().toString(36).slice(2, 9)}`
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
  for (const runDir of createdRunDirs) {
    const fullPath = path.join(process.cwd(), '.chanakya', 'runs', runDir)
    if (fs.existsSync(fullPath)) {
      fs.rmSync(fullPath, { recursive: true, force: true })
    }
  }
  createdRunDirs.length = 0
  closeDb()
})

// ---------------------------------------------------------------------------
// 1. JSONL output
// ---------------------------------------------------------------------------

describe('schema_version — JSONL output', () => {
  it('Session.append writes schema_version: 1 on every JSONL envelope', () => {
    const runId = mkRunId()
    const s = new Session(runId, 'task-1')
    s.append('tool_call', { tool: 'read_file' })
    const file = path.join(EVENTS_DIR, `${runId}.jsonl`)
    const raw = fs.readFileSync(file, 'utf8').trim()
    const envelope = JSON.parse(raw)
    expect(envelope.schema_version).toBe(1)
  })

  it('markComplete produces JSONL envelope with schema_version: 1', () => {
    const runId = mkRunId()
    const s = new Session(runId, 'task-2')
    s.markComplete('done')
    const evts = s.events()
    const taskComplete = evts.find(e => e.type === 'task_complete')
    expect(taskComplete).toBeDefined()
    expect(taskComplete!.schema_version).toBe(1)
  })

  it('markFailed produces JSONL envelope with schema_version: 1', () => {
    const runId = mkRunId()
    const s = new Session(runId, 'task-3')
    s.markFailed('crashed')
    const evts = s.events()
    const taskFailed = evts.find(e => e.type === 'task_failed')
    expect(taskFailed).toBeDefined()
    expect(taskFailed!.schema_version).toBe(1)
  })

  it('schema_version is at envelope level, NOT inside payload', () => {
    const runId = mkRunId()
    const s = new Session(runId, 'task-4')
    s.append('tool_result', { tool: 'run_cmd', output: 'ok' })
    const file = path.join(EVENTS_DIR, `${runId}.jsonl`)
    const raw = fs.readFileSync(file, 'utf8').trim()
    const envelope = JSON.parse(raw)
    // envelope-level
    expect(envelope.schema_version).toBe(1)
    // NOT inside the payload
    expect((envelope.payload as Record<string, unknown>).schema_version).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 2. SQL round-trip
// ---------------------------------------------------------------------------

describe('schema_version — SQL round-trip', () => {
  beforeAll(() => {
    // Use an in-memory SQLite DB for SQL tests to avoid FK issues with shared on-disk DB
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterAll(() => {
    delete process.env.CHANAKYA_DB_PATH
    closeDb()
  })

  it('appendEvent stores schema_version = 1 and getEventsSince returns it', () => {
    const runId = mkRunId()
    createRun(runId, 'test intent')
    appendEvent(runId, 'tool_call', { tool: 'bash' })
    const rows = getEventsSince(runId, 0)
    expect(rows.length).toBe(1)
    expect(rows[0].schema_version).toBe(CURRENT_SCHEMA_VERSION)
    expect(rows[0].schema_version).toBe(1)
  })

  it('Session.append → SQL row carries schema_version: 1', () => {
    const runId = mkRunId()
    createRun(runId, 'test intent')
    const s = new Session(runId, 'task-sql')
    s.append('agent_started', { agent: 'gemini' })
    const rows = getEventsSince(runId, 0)
    const row = rows.find(r => r.type === 'agent_started')
    expect(row).toBeDefined()
    expect(row!.schema_version).toBe(1)
  })

  it('multiple events all carry schema_version: 1 in SQL', () => {
    const runId = mkRunId()
    createRun(runId, 'test intent')
    const s = new Session(runId, 'task-multi')
    s.append('tool_call', { tool: 'read_file' })
    s.append('tool_result', { tool: 'read_file', output: 'content' })
    s.markComplete('done')
    const rows = getEventsSince(runId, 0)
    expect(rows.length).toBeGreaterThanOrEqual(3)
    for (const row of rows) {
      expect(row.schema_version).toBe(1)
    }
  })
})

// ---------------------------------------------------------------------------
// 3. Bus live emit envelope
// ---------------------------------------------------------------------------

describe('schema_version — RunBus live emit', () => {
  it('Session.append emits schema_version: 1 on bus envelope', () => {
    const runId = mkRunId()
    const bus = new RunBus(runId)
    const received: unknown[] = []
    bus.on('tool_call', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-bus', bus)
    s.append('tool_call', { tool: 'bash' })

    expect(received).toHaveLength(1)
    expect((received[0] as any).schema_version).toBe(1)
  })

  it('schema_version is on bus envelope, NOT inside nested payload', () => {
    const runId = mkRunId()
    const bus = new RunBus(runId)
    const received: unknown[] = []
    bus.on('tool_result', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-bus2', bus)
    s.append('tool_result', { tool: 'run_cmd', output: 'ok' })

    const envelope = received[0] as Record<string, unknown>
    expect(envelope.schema_version).toBe(1)
    // payload itself should not have schema_version
    expect((envelope.payload as Record<string, unknown>).schema_version).toBeUndefined()
  })

  it('task_complete bus emit carries schema_version: 1', () => {
    const runId = mkRunId()
    const bus = new RunBus(runId)
    const received: unknown[] = []
    bus.on('task_complete', (data: unknown) => received.push(data))

    const s = new Session(runId, 'task-bus3', bus)
    s.markComplete('all done')

    expect((received[0] as any).schema_version).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 4 + 5. SSE live + replay
// ---------------------------------------------------------------------------

describe('schema_version — SSE stream', () => {
  const servers: ObserverServer[] = []

  afterEach(async () => {
    for (const s of servers) {
      await s.stop().catch(() => {})
    }
    servers.length = 0
  })

  it('live SSE event includes schema_version in emitted JSON', async () => {
    const runId = mkRunId()
    createdRunDirs.push(runId)
    const bus = new RunBus(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
    servers.push(server)
    await server.start()

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events`, { signal: controller.signal })
    expect(res.status).toBe(200)

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    let accumulated = ''
    const readLoop = async () => {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        accumulated += decoder.decode(value, { stream: true })
        if (accumulated.includes('\n\n')) break
      }
    }
    const readPromise = readLoop()

    await new Promise(r => setTimeout(r, 20))

    // Session.append so schema_version is on the bus envelope
    const s = new Session(runId, 'task-sse', bus)
    s.append('tool_call', { tool: 'bash', input: {} })

    await readPromise
    controller.abort()

    const dataLine = accumulated.split('\n').find(l => l.startsWith('data:'))!
    expect(dataLine).toBeDefined()
    const parsed = JSON.parse(dataLine.slice('data:'.length).trim())
    expect(parsed.event).toBe('tool_call')
    // args[0] is the bus envelope — must carry schema_version
    expect(parsed.args[0].schema_version).toBe(1)
  })

  it('SSE replay event (via ?since=0) includes schema_version in replayed JSON', async () => {
    const runId = mkRunId()
    createdRunDirs.push(runId)
    // Use in-memory DB for the replay test so we can write a proper run row
    process.env.CHANAKYA_DB_PATH = ':memory:'
    closeDb()
    try {
      createRun(runId, 'test intent for replay')
      const bus = new RunBus(runId)
      const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
      servers.push(server)
      await server.start()

      // Write an event to SQL before opening the SSE connection
      const s = new Session(runId, 'task-replay', bus)
      s.append('agent_started', { agent: 'gemini' })

      // Short wait to ensure SQL is committed
      await new Promise(r => setTimeout(r, 20))

      // Open SSE with ?since=0 to trigger replay
      const controller = new AbortController()
      const res = await fetch(`${server.url}/events?since=0`, { signal: controller.signal })
      expect(res.status).toBe(200)

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()

      // Race the read loop against a timeout so the test cannot hang
      let accumulated = ''
      const readLoop = async () => {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          accumulated += decoder.decode(value, { stream: true })
          if (accumulated.includes('\n\n')) break
        }
      }
      await Promise.race([
        readLoop(),
        new Promise<void>(resolve => setTimeout(resolve, 5000)),
      ])
      controller.abort()

      const dataLine = accumulated.split('\n').find(l => l.startsWith('data:'))
      expect(dataLine).toBeDefined()
      const parsed = JSON.parse(dataLine!.slice('data:'.length).trim())
      expect(parsed.replayed).toBe(true)
      // Replayed event envelope must include schema_version
      expect(parsed.args[0].schema_version).toBe(1)
    } finally {
      delete process.env.CHANAKYA_DB_PATH
      closeDb()
    }
  })
})
