/**
 * Unit tests for ChanakayaStdioServer.
 *
 * After Phase 37 T3, ChanakayaStdioServer routes all task dispatch through
 * RunCoordinator (one per run). These tests mock RunCoordinator at the class level
 * so no real sandboxes / agent processes are spawned.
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

function makeCoordinatorMock(overrides: Partial<{
  spawnTaskResult: Awaited<ReturnType<RunCoordinator['spawnTask']>>
  graphNodes: ReturnType<RunCoordinator['taskGraph']>['allNodes'] extends () => infer R ? R : never
}> = {}) {
  const spawnTaskResult = overrides.spawnTaskResult ?? {
    taskId: 'mock-task-id',
    status: 'success' as const,
    prUrl: 'https://github.com/org/repo/pull/1',
    diff: 'diff --git b/test.txt...',
    summary: 'wrote test.txt',
    artifacts: [],
  }

  const graphNodes = overrides.graphNodes ?? []

  const coordinatorInstance = {
    initialize: vi.fn().mockResolvedValue(undefined),
    spawnTask: vi.fn().mockResolvedValue(spawnTaskResult),
    taskGraph: vi.fn().mockReturnValue({
      allNodes: vi.fn().mockReturnValue(graphNodes),
    }),
  }

  // Must use function syntax so new RunCoordinator() works as a constructor
  vi.mocked(RunCoordinator).mockImplementation(function() {
    return coordinatorInstance as unknown as RunCoordinator
  } as unknown as new () => RunCoordinator)
  return coordinatorInstance
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ChanakayaStdioServer', () => {
  let server: ChanakayaStdioServer

  beforeEach(() => {
    vi.clearAllMocks()
    makeCoordinatorMock()
    server = new ChanakayaStdioServer()
  })

  it('start_run returns a runId', async () => {
    const result = await server.handleTool('start_run', { intent: 'build a feature' })
    const parsed = JSON.parse(result)
    expect(parsed.runId).toBeTruthy()
    expect(typeof parsed.runId).toBe('string')
  })

  it('start_run initializes a RunCoordinator', async () => {
    await server.handleTool('start_run', { intent: 'build a feature' })
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>
    expect(instance.initialize).toHaveBeenCalledOnce()
  })

  it('spawn_agent calls coordinator.spawnTask', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>

    await server.handleTool('spawn_agent', { runId, name: 'write-file', intent: 'write hello.txt' })

    expect(instance.spawnTask).toHaveBeenCalledWith({
      name: 'write-file',
      intent: 'write hello.txt',
      agentType: 'auto',
      model: undefined,
      parentThreadId: undefined,
    })
  })

  it('spawn_agent forwards intentCategory and publishMode', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>

    await server.handleTool('spawn_agent', {
      runId,
      name: 'research-task',
      intent: 'trace flaky integration failure',
      intentCategory: 'reasoning',
      publishMode: 'none',
    })

    expect(instance.spawnTask).toHaveBeenCalledWith({
      name: 'research-task',
      intent: 'trace flaky integration failure',
      agentType: 'auto',
      model: undefined,
      intentCategory: 'reasoning',
      publishMode: 'none',
      parentThreadId: undefined,
    })
  })

  it('spawn_agent returns structured result with prUrl', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'write-file', intent: 'write hello.txt' })
    )
    expect(result.taskId).toBe('mock-task-id')
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/1')
    expect(result.diff).toBeTruthy()
    expect(result.summary).toBe('wrote test.txt')
    expect(Array.isArray(result.artifacts)).toBe(true)
  })

  it('spawn_agent returns failure status if coordinator.spawnTask returns failure', async () => {
    makeCoordinatorMock({
      spawnTaskResult: {
        taskId: 'fail-id',
        status: 'failure',
        diff: '',
        summary: 'mock agent failed',
        artifacts: [],
        error: 'mock agent failed',
      },
    })
    server = new ChanakayaStdioServer()

    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test-fail' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'fail-agent', intent: 'cause failure' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toBe('mock agent failed')
  })

  it('spawn_agent with malformed input returns failure status', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test-malformed' }))

    let result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, intent: 'write file' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('Validation Error')

    result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'write-file' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('Validation Error')
  })

  it('spawn_agents_parallel returns array of results', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const results = JSON.parse(
      await server.handleTool('spawn_agents_parallel', {
        runId,
        tasks: [
          { name: 'task-a', intent: 'do a' },
          { name: 'task-b', intent: 'do b' },
        ],
      })
    )
    expect(Array.isArray(results)).toBe(true)
    expect(results).toHaveLength(2)
    expect(results[0].status).toBe('success')
    expect(results[1].status).toBe('success')
  })

  it('get_run_status reads from coordinator graph', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>

    // Replace graph nodes with a completed task
    instance.taskGraph.mockReturnValue({
      allNodes: vi.fn().mockReturnValue([
        {
          taskId: 't1',
          name: 'task-1',
          status: 'completed',
          summary: 'did the thing',
          diff: 'diff --git',
          failureReason: undefined,
        },
      ]),
    })

    const status = JSON.parse(await server.handleTool('get_run_status', { runId }))
    expect(status.status).toBe('success')
    expect(status.tasks).toHaveLength(1)
    expect(status.tasks[0].name).toBe('task-1')
    expect(status.tasks[0].status).toBe('success')
    expect(status.tasks[0].summary).toBe('did the thing')
    expect(status.tasks[0].diff).toBe('diff --git')
  })

  it('returns error result for unknown runId', async () => {
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId: 'bad-id', name: 'x', intent: 'x' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('run not found')
  })

  it('spawn_reviewer constructs review intent and delegates to coordinator', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    // Override spawnTask to return a review summary
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>
    instance.spawnTask.mockResolvedValue({
      taskId: 'review-task-id',
      status: 'success',
      diff: '',
      summary: '{"approved":true,"comments":["looks good"]}',
      artifacts: [],
    })

    const result = JSON.parse(
      await server.handleTool('spawn_reviewer', {
        runId,
        prUrl: 'https://github.com/org/repo/pull/42',
        criteria: 'tests must cover happy path',
      })
    )
    expect(result.taskId).toBeTruthy()
    expect(typeof result.approved).toBe('boolean')
    expect(Array.isArray(result.comments)).toBe(true)
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/42')
    expect(result.approved).toBe(true)
    expect(result.comments).toEqual(['looks good'])
  })
})

describe('_spawnReviewer input validation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    makeCoordinatorMock()
  })

  it('rejects invalid prUrl', async () => {
    const srv = new ChanakayaStdioServer()
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId: startResult.runId, prUrl: 'javascript:alert(1)' })
    ) as { status: string; error: string }
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/invalid prurl/i)
  })

  it('truncates criteria over 2000 chars to produce a review intent under 4000 chars', async () => {
    const srv = new ChanakayaStdioServer()
    const longCriteria = 'a'.repeat(5000)
    // start_run instantiates the coordinator — get instance AFTER start_run
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }

    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>
    instance.spawnTask.mockResolvedValue({
      taskId: 'r1',
      status: 'success',
      diff: '',
      summary: '{"approved":true,"comments":[]}',
      artifacts: [],
    })

    await srv.handleTool('spawn_reviewer', {
      runId: startResult.runId,
      prUrl: 'https://github.com/foo/bar/pull/1',
      criteria: longCriteria,
    })

    const callArgs = instance.spawnTask.mock.calls[0][0] as { intent: string }
    expect(callArgs.intent.length).toBeLessThan(4000)
  })
})

describe('isError flag', () => {
  it('returns isError: true when tool result has status failure', async () => {
    const srv = new ChanakayaStdioServer()
    const result = await srv.handleTool('unknown_tool', {})
    const parsed = JSON.parse(result) as { error: string }
    expect(parsed.error).toBeTruthy()
    const isError = parsed['status'] === 'failure' || 'error' in parsed
    expect(isError).toBe(true)
  })
})

describe('MCP response shape normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    makeCoordinatorMock()
  })

  async function setupRun(srv: ChanakayaStdioServer) {
    const r = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    return r.runId
  }

  it('get_run_status returns failure status with error field when runId unknown', async () => {
    const srv = new ChanakayaStdioServer()
    const result = JSON.parse(await srv.handleTool('get_run_status', { runId: 'no-such-run' })) as Record<string, unknown>
    expect(result['status']).toBe('failure')
    expect(result['error']).toMatch(/run not found/)
  })

  it('get_run_status includes summary, error, diff fields per task', async () => {
    const srv = new ChanakayaStdioServer()
    const runId = await setupRun(srv)

    // Override graph nodes for this coordinator
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>
    instance.taskGraph.mockReturnValue({
      allNodes: vi.fn().mockReturnValue([
        {
          taskId: 't1',
          name: 'test-task',
          status: 'completed',
          summary: 'did the thing',
          diff: 'diff --git',
          failureReason: undefined,
        },
      ]),
    })

    const result = JSON.parse(await srv.handleTool('get_run_status', { runId })) as {
      status: string; tasks: Array<{ summary: string; diff: string }>
    }
    expect(result.status).toBe('success')
    expect(result.tasks[0].summary).toBe('did the thing')
    expect(result.tasks[0].diff).toBe('diff --git')
  })

  it('spawn_reviewer result includes status field', async () => {
    const srv = new ChanakayaStdioServer()
    const runId = await setupRun(srv)
    const instance = vi.mocked(RunCoordinator).mock.results[0].value as ReturnType<typeof makeCoordinatorMock>
    instance.spawnTask.mockResolvedValue({
      taskId: 'r1',
      status: 'success',
      diff: '',
      summary: '{"approved":true,"comments":["looks good"]}',
      artifacts: [],
    })
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId, prUrl: 'https://github.com/foo/bar/pull/1' })
    ) as { status: string; approved: boolean; comments: string[] }
    expect(result.status).toBe('success')
    expect(result.approved).toBe(true)
    expect(result.comments).toEqual(['looks good'])
  })
})
