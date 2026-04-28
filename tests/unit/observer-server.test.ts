// tests/unit/observer-server.test.ts
import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { ObserverServer } from '../../src/runtime/observer-server'
import { RunBus } from '../../src/runtime/run-bus'
import type { RunState, TaskNode } from '../../src/types/task'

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

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  return res.json()
}

describe('ObserverServer', () => {
  const servers: ObserverServer[] = []
  const createdRunDirs: string[] = []

  afterEach(async () => {
    for (const s of servers) {
      await s.stop().catch(() => {})
    }
    servers.length = 0

    // Clean up created observer-url files and their parent directories
    for (const runDir of createdRunDirs) {
      const fullPath = path.join(process.cwd(), '.chanakya', 'runs', runDir)
      if (fs.existsSync(fullPath)) {
        fs.rmSync(fullPath, { recursive: true, force: true })
      }
    }
    createdRunDirs.length = 0
  })

  it('start() assigns a port and URL', async () => {
    const runId = `obs-port-${Date.now()}`
    createdRunDirs.push(runId) // Track the created run directory
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }))
    servers.push(server)

    await server.start()

    expect(server.port).toBeGreaterThan(0)
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('GET / returns correct structure', async () => {
    const runId = `obs-struct-${Date.now()}`
    createdRunDirs.push(runId) // Track the created run directory
    const node = makeNode()
    const server = new ObserverServer(runId, () => ({ status: 'running' as RunState, tasks: [node], threads: [] }))
    servers.push(server)
    await server.start()

    const data = await getJson(`${server.url}/`) as Record<string, unknown>

    expect(data.runId).toBe(runId)
    expect(data.status).toBe('running')
    expect(Array.isArray(data.tasks)).toBe(true)
    const tasks = data.tasks as Array<Record<string, unknown>>
    expect(tasks).toHaveLength(1)
    expect(tasks[0].taskId).toBe('task-1')
    expect(tasks[0].name).toBe('root')
    expect(tasks[0].status).toBe('running')
    expect(Array.isArray(tasks[0].dependsOn)).toBe(true)
  })

  it('GET / reflects live state changes', async () => {
    const runId = `obs-live-${Date.now()}`
    createdRunDirs.push(runId) // Track the created run directory
    let currentStatus: RunState = 'running'
    const server = new ObserverServer(runId, () => ({ status: currentStatus, tasks: [], threads: [] }))
    servers.push(server)
    await server.start()

    const first = await getJson(`${server.url}/`) as Record<string, unknown>
    expect(first.status).toBe('running')

    currentStatus = 'completed'

    const second = await getJson(`${server.url}/`) as Record<string, unknown>
    expect(second.status).toBe('completed')
  })

  it('writes observer-url file on start()', async () => {
    const runId = `obs-file-${Date.now()}`
    createdRunDirs.push(runId) // Track the created run directory
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }))
    servers.push(server)
    await server.start()

    const urlFile = path.join(process.cwd(), '.chanakya', 'runs', runId, 'observer-url')
    expect(fs.existsSync(urlFile)).toBe(true)
    const contents = fs.readFileSync(urlFile, 'utf8')
    expect(contents).toBe(server.url)
  })

  it('stop() closes the server', async () => {
    const runId = `obs-stop-${Date.now()}`
    createdRunDirs.push(runId) // Track the created run directory
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }))
    servers.push(server)
    await server.start()

    const url = server.url
    await server.stop()

    await expect(fetch(`${url}/`)).rejects.toThrow()
  })

  // ---------------------------------------------------------------------------
  // SSE endpoint tests
  // ---------------------------------------------------------------------------

  it('GET /events returns 503 when no bus is attached', async () => {
    const runId = `obs-sse-nobus-${Date.now()}`
    createdRunDirs.push(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }))
    servers.push(server)
    await server.start()

    const res = await fetch(`${server.url}/events`)
    expect(res.status).toBe(503)
  })

  it('GET /events streams bus events as SSE data lines', async () => {
    const runId = `obs-sse-basic-${Date.now()}`
    createdRunDirs.push(runId)
    const bus = new RunBus(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
    servers.push(server)
    await server.start()

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events`, { signal: controller.signal })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    // Read chunks in background, accumulate text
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

    // Give a moment for the connection to be registered, then emit
    await new Promise(r => setTimeout(r, 20))
    bus.emit('tool_call', { taskId: 'task-abc', tool: 'bash' })

    await readPromise
    controller.abort()

    // Should contain a data: line with the event name
    expect(accumulated).toContain('data:')
    const dataLine = accumulated.split('\n').find(l => l.startsWith('data:'))!
    const parsed = JSON.parse(dataLine.slice('data:'.length).trim())
    expect(parsed.event).toBe('tool_call')
    expect(parsed.args[0]).toMatchObject({ taskId: 'task-abc', tool: 'bash' })
  })

  it('multiple concurrent subscribers each receive every event', async () => {
    const runId = `obs-sse-multi-${Date.now()}`
    createdRunDirs.push(runId)
    const bus = new RunBus(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
    servers.push(server)
    await server.start()

    const controller1 = new AbortController()
    const controller2 = new AbortController()

    const [res1, res2] = await Promise.all([
      fetch(`${server.url}/events`, { signal: controller1.signal }),
      fetch(`${server.url}/events`, { signal: controller2.signal }),
    ])
    expect(res1.status).toBe(200)
    expect(res2.status).toBe(200)

    const reader1 = res1.body!.getReader()
    const reader2 = res2.body!.getReader()
    const decoder = new TextDecoder()

    const collect = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      let text = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        if (text.includes('\n\n')) break
      }
      return text
    }

    await new Promise(r => setTimeout(r, 20))
    bus.emit('state:change', { runId, to: 'executing' })

    const [text1, text2] = await Promise.all([collect(reader1), collect(reader2)])
    controller1.abort()
    controller2.abort()

    for (const text of [text1, text2]) {
      const dataLine = text.split('\n').find(l => l.startsWith('data:'))!
      const parsed = JSON.parse(dataLine.slice('data:'.length).trim())
      expect(parsed.event).toBe('state:change')
    }
  })

  it('listener is unsubscribed on client disconnect (no leak)', async () => {
    const runId = `obs-sse-leak-${Date.now()}`
    createdRunDirs.push(runId)
    const bus = new RunBus(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
    servers.push(server)
    await server.start()

    const baselineCount = bus.anyListenerCount

    const controller = new AbortController()
    const res = await fetch(`${server.url}/events`, { signal: controller.signal })
    expect(res.status).toBe(200)

    // Consume initial headers, give server time to register the listener
    await new Promise(r => setTimeout(r, 30))
    expect(bus.anyListenerCount).toBe(baselineCount + 1)

    // Disconnect the client
    controller.abort()
    // Give server time to handle the close event and unsubscribe
    await new Promise(r => setTimeout(r, 50))

    expect(bus.anyListenerCount).toBe(baselineCount)
  })

  it('stream closes on terminal state (run:finished)', async () => {
    const runId = `obs-sse-term-${Date.now()}`
    createdRunDirs.push(runId)
    const bus = new RunBus(runId)
    const server = new ObserverServer(runId, () => ({ status: 'running', tasks: [], threads: [] }), bus)
    servers.push(server)
    await server.start()

    const res = await fetch(`${server.url}/events`)
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()

    await new Promise(r => setTimeout(r, 20))
    // Emit terminal event
    bus.emit('run:finished', { finalStatus: 'success' })

    // Read until stream is done (server closes it)
    let fullText = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      fullText += decoder.decode(value, { stream: true })
    }

    // The terminal event should be in the stream
    const dataLines = fullText.split('\n').filter(l => l.startsWith('data:'))
    expect(dataLines.length).toBeGreaterThan(0)
    const termLine = dataLines.find(l => l.includes('run:finished'))
    expect(termLine).toBeDefined()
    const parsed = JSON.parse(termLine!.slice('data:'.length).trim())
    expect(parsed.event).toBe('run:finished')

    // Listener should have been cleaned up after terminal close
    await new Promise(r => setTimeout(r, 30))
    // anyListenerCount should be 0 (was 1, removed on terminal)
    expect(bus.anyListenerCount).toBe(0)
  })
})
