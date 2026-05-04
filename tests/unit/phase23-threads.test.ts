import { describe, it, expect, vi, beforeEach } from 'vitest'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import { createRun, createThread, appendEvent, closeDb, getRunThreads, getThreadEvents, getThread } from '../../src/memory/sqlite'
import { Sandbox } from '../../src/runtime/sandbox'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'

vi.mock('../../src/agents/adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agents/adapters')>()
  return {
    ...actual,
    getAdapter: vi.fn().mockReturnValue({
      start: async function*() { yield { type: 'done', summary: 'subagent-summary' } },
      supportedModels: () => ['gemini-3.0-pro'],
      cancel: vi.fn()
    }),
  }
});

vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/fake/sb',
      branch: 'main',
      diffSinceBase: vi.fn().mockResolvedValue(''),
      commitAll: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('http://pr-url'),
    }),
  },
}))



vi.mock('../../src/agents/catalog', () => ({
  selectAgent: vi.fn().mockResolvedValue({
    name: 'gemini',
    bootstrap: vi.fn().mockResolvedValue(undefined),
    start: vi.fn().mockResolvedValue({
      on: vi.fn(),
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      kill: vi.fn(),
    }),
  }),
  AGENT_CATALOG: [],
}))

describe('Phase 23: Session Threads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CHANAKYA_DB_PATH = ':memory:'
  })

  afterEach(() => {
    closeDb()
  })

  it('passes parentThreadId to sub-agents via ContextPacket', async () => {
    const coordinator = new RunCoordinator()
    const intent = 'parent task'

    // Start the run
    const runPromise = coordinator.execute({ intent })

    // Give time for root task to spawn
    await new Promise(r => setTimeout(r, 50))

    const runId = (coordinator as any)._runId
    const threads = getRunThreads(runId)
    const rootTaskId = threads.find((t: any) => t.agent_name === 'coordinator').id

    // Let's manually register a subtask via ToolRegistry tools
    const bus = (coordinator as any)._bus
    const graph = (coordinator as any)._graph

    const session = new Session(runId, rootTaskId)
    const sandbox = await Sandbox.create(runId, rootTaskId, 'main')
    const toolset = ToolRegistry.assembleWithCoordination(sandbox, session, bus, graph, runId)

    const registerTaskTool = (toolset as any)._tools.get('register_task')!
    const result = await registerTaskTool.fn({ spec: { name: 'subtask', intent: 'subtask intent' } }, { session, sandboxRoot: '/fake/sb' })
    const { taskId: subTaskId } = JSON.parse(result)

    // Verify subtask thread has parent_id set correctly — this proves ContextPacket propagation
    const subThread = getThread(subTaskId)
    expect(subThread.parent_id).toBe(rootTaskId)

    // Wait for run to complete (root task harness mock resolves quickly)
    await runPromise
  })

  it('appends subtask_complete event to parent thread on completion', async () => {
    const coordinator = new RunCoordinator()
    const intent = 'test event folding'
    
    await coordinator.execute({ intent })
    await new Promise(r => setTimeout(r, 50))
    
    const runId = (coordinator as any)._runId
    const threads = getRunThreads(runId)
    const rootTaskId = threads.find((t: any) => t.agent_name === 'coordinator').id

    // Register a subtask
    const bus = (coordinator as any)._bus
    const graph = (coordinator as any)._graph
    const session = new Session(runId, rootTaskId)
    const sandbox = await Sandbox.create(runId, rootTaskId, 'main')
    const toolset = ToolRegistry.assembleWithCoordination(sandbox, session, bus, graph, runId)
    
    const registerTaskTool = (toolset as any)._tools.get('register_task')!
    const result = await registerTaskTool.fn({ spec: { name: 'subtask', intent: 'subtask intent' } }, { session, sandboxRoot: '/fake/sb' })
    const { taskId: subTaskId } = JSON.parse(result)

    // Verify subtask parent is set
    const subThread = getThread(subTaskId)
    expect(subThread.parent_id).toBe(rootTaskId)

    // Manually trigger completion of subtask
    // We'll mock the summary in SQLite as _handleTaskComplete expects it there
    appendEvent(runId, 'task_complete', { summary: 'subtask-summary' }, subTaskId)
    
    // Force coordinator back to running state if it finished
    ;(coordinator as any)._runState = 'running'
    
    await (coordinator as any)._handleTaskComplete(subTaskId)

    // Verify parent thread has a subtask_complete event for this specific subtask
    const parentEvents = getThreadEvents(rootTaskId)
    const subtaskCompleteEvents = parentEvents
      .filter(e => e.type === 'subtask_complete')
      .map(e => JSON.parse(e.payload))
    const subtaskCompleteEvent = subtaskCompleteEvents.find(p => p.taskId === subTaskId)

    expect(subtaskCompleteEvent).toBeDefined()
    expect(subtaskCompleteEvent.taskId).toBe(subTaskId)
    expect(subtaskCompleteEvent.summary).toBe('subtask-summary')
  })
})

