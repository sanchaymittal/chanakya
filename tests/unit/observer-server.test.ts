// tests/unit/observer-server.test.ts
import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { ObserverServer } from '../../src/runtime/observer-server'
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
})
