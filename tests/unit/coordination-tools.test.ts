import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { TaskGraph } from '../../src/runtime/task-graph'
import { makeRegisterTask } from '../../src/tools/register-task'
import { closeDb, createRun, createThread } from '../../src/memory/sqlite'
import { makeGetTaskStatus } from '../../src/tools/get-task-status'
import { makeGetTaskResult } from '../../src/tools/get-task-result'
import { makeGetRunGraph } from '../../src/tools/get-run-graph'
import { sessionRead } from '../../src/tools/session-read'
import { Session } from '../../src/runtime/session'

afterAll(() => closeDb())

/** Create a minimal ctx with a real Session so threadId is available.
 *  Also pre-creates the thread row so register_task doesn't throw on unknown threadId. */
function makeCtx(runId: string, taskId?: string) {
  const id = taskId ?? uuidv4()
  createThread(id, runId, null, 'auto')
  const session = new Session(runId, id)
  return { sandboxRoot: '/tmp', session }
}

describe('register_task', () => {
  it('registers a task with no deps — returns taskId and name', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const result = JSON.parse(
      await tool({ spec: { name: 'my-task', intent: 'do something' }, dependsOn: [] }, makeCtx(runId))
    )
    expect(result.taskId).toBeDefined()
    expect(result.name).toBe('my-task')
  })

  it('task with no deps transitions to ready', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const { taskId } = JSON.parse(
      await tool({ spec: { name: 'ready-task', intent: 'go' }, dependsOn: [] }, makeCtx(runId))
    )
    expect(graph.get(taskId)?.status).toBe('ready')
  })

  it('task with unmet deps transitions to blocked', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const { taskId: aId } = JSON.parse(
      await tool({ spec: { name: 'dep-a', intent: 'first' }, dependsOn: [] }, makeCtx(runId))
    )
    const { taskId: bId } = JSON.parse(
      await tool({ spec: { name: 'dep-b', intent: 'second' }, dependsOn: ['dep-a'] }, makeCtx(runId))
    )
    expect(graph.get(aId)?.status).toBe('ready')
    expect(graph.get(bId)?.status).toBe('blocked')
  })

  it('returns error for unknown dep name', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const result = JSON.parse(
      await tool({ spec: { name: 'orphan', intent: 'x' }, dependsOn: ['nonexistent'] }, makeCtx(runId))
    )
    expect(result.error).toContain('unknown task name')
  })

  it('returns error on duplicate name', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    await tool({ spec: { name: 'dup', intent: 'first' }, dependsOn: [] }, makeCtx(runId))
    const result = JSON.parse(
      await tool({ spec: { name: 'dup', intent: 'second' }, dependsOn: [] }, makeCtx(runId))
    )
    expect(result.error).toContain('duplicate task name')
  })

  it('emits task:registered then task:ready on bus', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)
    const events: string[] = []
    bus.on('task:registered', () => events.push('task:registered'))
    bus.on('task:ready', () => events.push('task:ready'))

    await tool({ spec: { name: 'bus-task', intent: 'x' }, dependsOn: [] }, makeCtx(runId))
    expect(events).toContain('task:registered')
    expect(events).toContain('task:ready')
  })

  it('resolves dependsOn by name to taskIds in graph', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const { taskId: parentId } = JSON.parse(
      await tool({ spec: { name: 'parent', intent: 'p' }, dependsOn: [] }, makeCtx(runId))
    )
    const { taskId: childId } = JSON.parse(
      await tool({ spec: { name: 'child', intent: 'c' }, dependsOn: ['parent'] }, makeCtx(runId))
    )
    const childNode = graph.get(childId)
    expect(childNode?.dependsOn).toContain(parentId)
  })

  it('persists task to SQLite via insertDagTask', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)
    const { getDagTaskById } = await import('../../src/memory/sqlite')

    const { taskId } = JSON.parse(
      await tool({ spec: { name: 'persisted', intent: 'save me' }, dependsOn: [] }, makeCtx(runId))
    )
    const row = getDagTaskById(taskId)
    expect(row).toBeDefined()
    expect(row?.name).toBe('persisted')
    expect(row?.status).toBe('ready')
  })
})

describe('task_failed tool', () => {
  it('calls session.markFailed with the given reason', async () => {
    const { taskFailed } = await import('../../src/tools/task-failed')
    const { Session } = await import('../../src/runtime/session')
    const session = new Session(uuidv4(), uuidv4())
    const ctx = { sandboxRoot: '/tmp', session }
    await taskFailed({ reason: 'I give up' }, ctx)
    expect(session.isFailed()).toBe(true)
    expect(session.failureReason).toBe('I give up')
    expect(session.isComplete()).toBe(true)
  })

  it('returns { ok: true }', async () => {
    const { taskFailed } = await import('../../src/tools/task-failed')
    const { Session } = await import('../../src/runtime/session')
    const session = new Session(uuidv4(), uuidv4())
    const result = await taskFailed({ reason: 'oops' }, { sandboxRoot: '/tmp', session })
    expect(JSON.parse(result).ok).toBe(true)
  })
})

describe('get_task_status', () => {
  it('returns status for a known task by name', async () => {
    const runId2 = uuidv4()
    createRun(runId2, 'test-intent')
    const bus2 = new RunBus(runId2)
    const graph2 = new TaskGraph()
    const reg = makeRegisterTask(bus2, graph2, runId2)
    const { taskId } = JSON.parse(await reg({ spec: { name: 'status-test', intent: 'x' }, dependsOn: [] }, makeCtx(runId2)))

    const getStatus = makeGetTaskStatus(runId2)
    const result = JSON.parse(await getStatus({ nameOrId: 'status-test' }, {}))
    expect(result.name).toBe('status-test')
    expect(result.status).toBe('ready')
    expect(result.taskId).toBe(taskId)
  })

  it('returns error for unknown task', async () => {
    const getStatus = makeGetTaskStatus(uuidv4())
    const result = JSON.parse(await getStatus({ nameOrId: 'ghost' }, {}))
    expect(result.error).toBeDefined()
  })
})

describe('get_task_result', () => {
  it('returns error when task not yet completed', async () => {
    const runId3 = uuidv4()
    createRun(runId3, 'test-intent')
    const bus3 = new RunBus(runId3)
    const graph3 = new TaskGraph()
    const reg = makeRegisterTask(bus3, graph3, runId3)
    await reg({ spec: { name: 'result-test', intent: 'x' }, dependsOn: [] }, makeCtx(runId3))

    const getResult = makeGetTaskResult(runId3)
    const result = JSON.parse(await getResult({ nameOrId: 'result-test' }, {}))
    expect(result.error).toContain('not yet completed')
  })

  it('returns diff and summary for completed task', async () => {
    const runId4 = uuidv4()
    createRun(runId4, 'test-intent')
    const bus4 = new RunBus(runId4)
    const graph4 = new TaskGraph()
    const reg = makeRegisterTask(bus4, graph4, runId4)
    const { taskId } = JSON.parse(await reg({ spec: { name: 'done-task', intent: 'x' }, dependsOn: [] }, makeCtx(runId4)))

    const { updateDagTaskStatus: upd } = await import('../../src/memory/sqlite')
    upd(taskId, 'completed', { diff: '+ foo', summary: 'done!' })

    const getResult = makeGetTaskResult(runId4)
    const result = JSON.parse(await getResult({ nameOrId: 'done-task' }, {}))
    expect(result.diff).toBe('+ foo')
    expect(result.summary).toBe('done!')
    expect(result.status).toBe('completed')
  })
})

describe('get_run_graph', () => {
  it('returns all tasks for the current run', async () => {
    const runId5 = uuidv4()
    createRun(runId5, 'test-intent')
    const bus5 = new RunBus(runId5)
    const graph5 = new TaskGraph()
    const reg = makeRegisterTask(bus5, graph5, runId5)
    await reg({ spec: { name: 'graph-a', intent: 'x' }, dependsOn: [] }, makeCtx(runId5))
    await reg({ spec: { name: 'graph-b', intent: 'y' }, dependsOn: [] }, makeCtx(runId5))

    const getGraph = makeGetRunGraph(runId5)
    const result = JSON.parse(await getGraph({}, {}))
    expect(result.runId).toBe(runId5)
    expect(result.tasks.length).toBe(2)
    const names = result.tasks.map((t: { name: string }) => t.name)
    expect(names).toContain('graph-a')
    expect(names).toContain('graph-b')
  })
})

describe('session_read', () => {
  it('returns events for a given sessionId', async () => {
    const runId6 = uuidv4()
    createRun(runId6, 'test-session-read')
    const taskId6 = uuidv4()
    const session6 = new Session(runId6, taskId6)
    session6.append('hello', { msg: 'world' })

    const result = JSON.parse(
      await sessionRead({ sessionId: session6.sessionId }, { sandboxRoot: '/tmp', session: session6 })
    )
    expect(result.events.length).toBeGreaterThan(0)
    expect(result.events[0].type).toBe('hello')
  })

  it('returns empty events for unknown sessionId', async () => {
    const runId7 = uuidv4()
    const session7 = new Session(runId7, 'task-1')
    const result = JSON.parse(
      await sessionRead({ sessionId: 'nope:task-1' }, { sandboxRoot: '/tmp', session: session7 })
    )
    expect(result.events).toEqual([])
  })
})

import { ToolRegistry } from '../../src/runtime/tool-registry'
import { Sandbox } from '../../src/runtime/sandbox'
import fs from 'fs'
import os from 'os'
import path from 'path'

describe('ToolRegistry.assembleWithCoordination', () => {
  it('produces a ToolSet with 12 tools including all coordination tools', () => {
    const runId7 = uuidv4()
    const session7 = new Session(runId7, uuidv4())
    const bus7 = new RunBus(runId7)
    const graph7 = new TaskGraph()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-tool-'))
    const fakeSandbox = new Sandbox(tmpDir, 'fake/branch')

    const toolset = ToolRegistry.assembleWithCoordination(fakeSandbox, session7, bus7, graph7, runId7)
    const names = toolset.definitions().map(d => d.name)

    const expected = [
      'read_file', 'write_file', 'run_command', 'git_diff', 'graphify_query', 'task_complete',
      'register_task', 'task_failed', 'get_task_status', 'get_task_result', 'get_run_graph', 'session_read', 'report_tokens',
      'claim_task',
    ]
    for (const name of expected) {
      expect(names).toContain(name)
    }
    expect(names.length).toBe(14)

    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
})
