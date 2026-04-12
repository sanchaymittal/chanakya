import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { RunBus } from '../../src/runtime/run-bus'
import { TaskGraph } from '../../src/runtime/task-graph'
import { makeRegisterTask } from '../../src/tools/register-task'
import { closeDb, createRun } from '../../src/memory/sqlite'

afterAll(() => closeDb())

describe('register_task', () => {
  it('registers a task with no deps — returns taskId and name', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    const result = JSON.parse(
      await tool({ spec: { name: 'my-task', intent: 'do something' }, dependsOn: [] }, {})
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
      await tool({ spec: { name: 'ready-task', intent: 'go' }, dependsOn: [] }, {})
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
      await tool({ spec: { name: 'dep-a', intent: 'first' }, dependsOn: [] }, {})
    )
    const { taskId: bId } = JSON.parse(
      await tool({ spec: { name: 'dep-b', intent: 'second' }, dependsOn: ['dep-a'] }, {})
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
      await tool({ spec: { name: 'orphan', intent: 'x' }, dependsOn: ['nonexistent'] }, {})
    )
    expect(result.error).toContain('unknown task name')
  })

  it('returns error on duplicate name', async () => {
    const runId = uuidv4()
    createRun(runId, 'test-intent')
    const bus = new RunBus(runId)
    const graph = new TaskGraph()
    const tool = makeRegisterTask(bus, graph, runId)

    await tool({ spec: { name: 'dup', intent: 'first' }, dependsOn: [] }, {})
    const result = JSON.parse(
      await tool({ spec: { name: 'dup', intent: 'second' }, dependsOn: [] }, {})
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

    await tool({ spec: { name: 'bus-task', intent: 'x' }, dependsOn: [] }, {})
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
      await tool({ spec: { name: 'parent', intent: 'p' }, dependsOn: [] }, {})
    )
    const { taskId: childId } = JSON.parse(
      await tool({ spec: { name: 'child', intent: 'c' }, dependsOn: ['parent'] }, {})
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
      await tool({ spec: { name: 'persisted', intent: 'save me' }, dependsOn: [] }, {})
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
