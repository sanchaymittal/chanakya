/**
 * Unit tests: ChanakayaStdioServer routes through RunCoordinator (Phase 37 T3).
 *
 * Verifies:
 * - start_run instantiates a RunCoordinator and calls initialize()
 * - spawn_agent writes a task to the coordinator's graph (via spawnTask)
 * - get_run_status returns graph state, not a separate in-memory map
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../src/coordinator/run-coordinator')
vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  createThread: vi.fn(),
  updateThreadStatus: vi.fn(),
  getRunThreads: vi.fn().mockReturnValue([]),
  getThreadEvents: vi.fn().mockReturnValue([]),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type NodeShape = {
  taskId: string
  name: string
  status: string
  summary?: string
  diff?: string
  failureReason?: string
}

function buildCoordinatorMock(nodes: NodeShape[] = []) {
  const graphMock = { allNodes: vi.fn().mockReturnValue(nodes) }
  const instance = {
    initialize: vi.fn().mockResolvedValue(undefined),
    spawnTask: vi.fn().mockImplementation(async (args: { name: string; intent: string }) => ({
      taskId: `task-${args.name}`,
      status: 'success' as const,
      prUrl: 'https://github.com/org/repo/pull/99',
      diff: `diff for ${args.name}`,
      summary: `summary of ${args.name}`,
      artifacts: [],
    })),
    taskGraph: vi.fn().mockReturnValue(graphMock),
    _graphMock: graphMock,
  }
  // Must use function syntax so new RunCoordinator() works as a constructor
  vi.mocked(RunCoordinator).mockImplementation(function() {
    return instance as unknown as RunCoordinator
  } as unknown as new () => RunCoordinator)
  return instance
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ChanakayaStdioServer — coordinator wiring (T3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    buildCoordinatorMock()
  })

  it('start_run instantiates exactly one RunCoordinator', async () => {
    const server = new ChanakayaStdioServer()
    await server.handleTool('start_run', { intent: 'test intent', baseBranch: 'main' })
    expect(vi.mocked(RunCoordinator)).toHaveBeenCalledOnce()
  })

  it('start_run calls coordinator.initialize with the run id, intent, and baseBranch', async () => {
    const instance = buildCoordinatorMock()
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'my intent', baseBranch: 'dev' }))

    expect(instance.initialize).toHaveBeenCalledWith({
      runId,
      intent: 'my intent',
      baseBranch: 'dev',
    })
  })

  it('spawn_agent calls coordinator.spawnTask (not dispatchOneTask directly)', async () => {
    const instance = buildCoordinatorMock()
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))

    await server.handleTool('spawn_agent', { runId, name: 'my-task', intent: 'do the thing', agent: 'claude-code' })

    expect(instance.spawnTask).toHaveBeenCalledWith({
      name: 'my-task',
      intent: 'do the thing',
      agentType: 'claude-code',
      model: undefined,
      parentThreadId: undefined,
    })
  })

  it('spawn_agent result comes from coordinator.spawnTask', async () => {
    buildCoordinatorMock()
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))

    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'my-task', intent: 'do the thing' })
    )

    expect(result.taskId).toBe('task-my-task')
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/99')
    expect(result.diff).toBe('diff for my-task')
    expect(result.summary).toBe('summary of my-task')
  })

  it('get_run_status reads from coordinator.taskGraph(), not a separate _runs map', async () => {
    const instance = buildCoordinatorMock()
    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))

    // Simulate tasks added to the graph via spawnTask
    instance._graphMock.allNodes.mockReturnValue([
      { taskId: 'tid1', name: 'first-task', status: 'completed', summary: 'done', diff: 'some diff', failureReason: undefined },
      { taskId: 'tid2', name: 'second-task', status: 'failed', summary: 'oops', diff: '', failureReason: 'agent timeout' },
    ])

    const status = JSON.parse(await server.handleTool('get_run_status', { runId }))

    expect(status.status).toBe('success')
    expect(status.tasks).toHaveLength(2)

    const t1 = status.tasks.find((t: { name: string }) => t.name === 'first-task')
    expect(t1.status).toBe('success')      // 'completed' → 'success'
    expect(t1.summary).toBe('done')
    expect(t1.diff).toBe('some diff')

    const t2 = status.tasks.find((t: { name: string }) => t.name === 'second-task')
    expect(t2.status).toBe('failure')      // 'failed' → 'failure'
    expect(t2.error).toBe('agent timeout') // failureReason → error
  })

  it('get_run_status returns failure for unknown runId (coordinator not found)', async () => {
    buildCoordinatorMock()
    const server = new ChanakayaStdioServer()
    // Don't call start_run — coordinator is never registered
    const result = JSON.parse(await server.handleTool('get_run_status', { runId: 'nonexistent' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/run not found/)
  })

  it('different start_run calls produce independent coordinators', async () => {
    buildCoordinatorMock()
    const server = new ChanakayaStdioServer()

    const { runId: runId1 } = JSON.parse(await server.handleTool('start_run', { intent: 'run 1' }))
    const { runId: runId2 } = JSON.parse(await server.handleTool('start_run', { intent: 'run 2' }))

    expect(runId1).not.toBe(runId2)
    expect(vi.mocked(RunCoordinator)).toHaveBeenCalledTimes(2)
  })
})
