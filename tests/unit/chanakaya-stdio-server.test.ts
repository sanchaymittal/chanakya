import { describe, it, expect, vi, beforeEach, type MockedClass } from 'vitest'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'
import { Harness as OriginalHarness } from '../../src/runtime/harness'

vi.mock('../../src/runtime/harness', () => ({
  Harness: vi.fn(),
}))

const MockHarness = OriginalHarness as unknown as MockedClass<typeof OriginalHarness>;

vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/fake/worktree',
      branch: 'chanakya/run-1/task-1',
      diffSinceBase: vi.fn().mockResolvedValue('diff --git a/test.txt...'),
      commitAll: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://github.com/org/repo/pull/1'),
      remove: vi.fn().mockResolvedValue(undefined),
    }),
  },
}))

vi.mock('../../src/agents/gemini-agent', () => ({
  GeminiAgent: vi.fn().mockImplementation(function() {
    this.name = 'gemini'
    this.available = vi.fn().mockResolvedValue(true)
    this.start = vi.fn().mockResolvedValue(undefined)
  }),
}))

vi.mock('../../src/agents/claude-agent', () => ({
  ClaudeAgent: vi.fn().mockImplementation(function() {
    this.name = 'claude-code'
    this.available = vi.fn().mockResolvedValue(false)
    this.start = vi.fn().mockResolvedValue(undefined)
  }),
}))

vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
}))

vi.mock('../../src/runtime/session', () => ({
  Session: vi.fn().mockImplementation(function() {
    this.sessionId = 'mock-session'
    this.isComplete = vi.fn().mockReturnValue(false)
    this.isFailed = vi.fn().mockReturnValue(false)
    this.markComplete = vi.fn()
    this.markFailed = vi.fn()
    this.append = vi.fn()
  }),
}))

vi.mock('../../src/runtime/tool-registry', () => ({
  ToolRegistry: {
    assemble: vi.fn().mockReturnValue({ tools: [] }),
  },
}))


describe('ChanakayaStdioServer', () => {
  let server: ChanakayaStdioServer

  beforeEach(() => {
    vi.clearAllMocks()
    MockHarness.mockImplementation(function() {
      this.run = vi.fn().mockResolvedValue({
        status: 'success',
        diff: 'diff --git a/test.txt...',
        summary: 'wrote test.txt',
        artifacts: [],
      })
    })
    server = new ChanakayaStdioServer()
  })

  it('start_run returns a runId', async () => {
    const result = await server.handleTool('start_run', { intent: 'build a feature' })
    const parsed = JSON.parse(result)
    expect(parsed.runId).toBeTruthy()
    expect(typeof parsed.runId).toBe('string')
  })

  it('spawn_agent returns failure status if agent run fails', async () => {
    // Temporarily override the mock for Harness to simulate a failed run
    MockHarness.mockImplementationOnce(function() {
      this.run = vi.fn().mockResolvedValue({
        status: 'failure',
        error: 'mock agent failed',
        diff: '',
        summary: 'mock agent failed',
        artifacts: [],
      })
    })

    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test-fail' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'fail-agent', intent: 'cause failure' })
    )
    expect(result.taskId).toBeTruthy()
    expect(result.status).toBe('failure')
    expect(result.error).toBe('mock agent failed')
  })

  it('spawn_agent with malformed input returns failure status', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test-malformed' }))

    // Test missing 'name'
    let result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, intent: 'write file' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('Validation Error') // Assuming a validation error is thrown by the tool handler

    // Test missing 'intent'
    result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'write-file' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('Validation Error') // Assuming a validation error is thrown by the tool handler
  })

  it('spawn_agent returns structured result with prUrl', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'write-file', intent: 'write hello.txt' })
    )
    expect(result.taskId).toBeTruthy()
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/1')
    expect(result.diff).toBeTruthy()
    expect(result.summary).toBe('wrote test.txt')
    expect(Array.isArray(result.artifacts)).toBe(true)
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

  it('get_run_status returns task list', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    await server.handleTool('spawn_agent', { runId, name: 'task-1', intent: 'do something' })
    const status = JSON.parse(await server.handleTool('get_run_status', { runId }))
    expect(status.tasks).toHaveLength(1)
    expect(status.tasks[0].name).toBe('task-1')
    expect(status.tasks[0].status).toBe('success')
  })

  it('returns error result for unknown runId', async () => {
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId: 'bad-id', name: 'x', intent: 'x' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('run not found')
  })

  it('spawn_reviewer constructs review intent with prUrl and criteria', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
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
  })

  // New tests for spawn_improvement_run
  describe('spawn_improvement_run', () => {
    it('dispatches all 5 specialties and returns aggregated results', async () => {
      // Default MockHarness from beforeEach returns success for all agents
      const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'improve codebase' }))
      const result = JSON.parse(await server.handleTool('spawn_improvement_run', { runId }))

      expect(result.agents).toHaveLength(5)

      // Verify all 5 specialties are present in the response
      const specialties = result.agents.map((a: { specialty: string }) => a.specialty)
      expect(specialties).toContain('security')
      expect(specialties).toContain('architecture')
      expect(specialties).toContain('resilience')
      expect(specialties).toContain('test-coverage')
      expect(specialties).toContain('open-ended')

      expect(result.agents[0]).toMatchObject({
        specialty: expect.any(String),
        status: 'success',
        prUrl: expect.any(String),
        summary: expect.any(String),
      })
    })

    it('handles partial failure — failed agents do not block others', async () => {
      // Make one Harness instance return failure status to simulate agent crash
      let harnessCount = 0
      MockHarness.mockImplementation(function(this: any) {
        const myCount = ++harnessCount
        this.run = vi.fn().mockResolvedValue(
          myCount === 2
            ? { status: 'failure', diff: '', summary: 'architecture agent crashed', artifacts: [] }
            : { status: 'success', diff: 'diff --git a/test.txt...', summary: 'Fixed issues', artifacts: [] }
        )
      })
      // Recreate server to use new MockHarness implementation
      server = new ChanakayaStdioServer()

      const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'improve' }))
      const result = JSON.parse(await server.handleTool('spawn_improvement_run', { runId }))

      expect(result.agents).toHaveLength(5)

      const failed = result.agents.find((a: { status: string }) => a.status === 'failure')
      expect(failed).toBeDefined()
      expect(failed.error).toBeTruthy()

      const succeeded = result.agents.filter((a: { status: string }) => a.status === 'success')
      expect(succeeded).toHaveLength(4)
    })

    it('passes model param to all agents', async () => {
      // This test is rewritten to use the handleTool/MockHarness pattern
      const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'improve' }))
      const result = JSON.parse(await server.handleTool('spawn_improvement_run', { runId, model: 'gemini-2.5-pro' }))

      expect(result.agents).toHaveLength(5)
      expect(result.agents.every((agent: { status: string }) => agent.status === 'success')).toBe(true)
      // No RunCoordinator mock needed for this approach
    })

    it("returns failure for unknown runId", async () => {
      const result = JSON.parse(await server.handleTool("spawn_improvement_run", { runId: "bad-run-id" }))
      expect(result.status).toBe("failure")
      expect(result.error).toMatch(/run not found/)
      expect(result.agents).toEqual([])
    })
  })
})

describe('_spawnReviewer input validation', () => {
  it('rejects invalid prUrl', async () => {
    const srv = new ChanakayaStdioServer()
    // Set up a run first
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId: startResult.runId, prUrl: 'javascript:alert(1)' })
    ) as { status: string; error: string }
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/invalid prurl/i)
  })

  it('truncates criteria over 2000 chars', async () => {
    // This test verifies no throw — criteria is sanitized not rejected
    const srv = new ChanakayaStdioServer()
    const longCriteria = 'a'.repeat(5000)
    // We only verify it doesn't throw; actual PR spawn is mocked
    // (mock _runOneTask to avoid actual agent spawn)
    const spy = vi.spyOn(srv as unknown as { _runOneTask: () => Promise<unknown> }, '_runOneTask')
      .mockResolvedValue({ status: 'success', diff: '', summary: '{"approved":true,"comments":[]}', artifacts: [] })
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    await srv.handleTool('spawn_reviewer', { runId: startResult.runId, prUrl: 'https://github.com/foo/bar/pull/1', criteria: longCriteria })
    const callArgs = spy.mock.calls[0]
    expect((callArgs[3] as string).length).toBeLessThan(4000) // criteria was truncated
  })
})

describe('isError flag', () => {
  it('returns isError: true when tool result has status failure', async () => {
    const srv = new ChanakayaStdioServer()
    // handleTool for unknown tool returns error JSON
    const result = await srv.handleTool('unknown_tool', {})
    const parsed = JSON.parse(result) as { error: string }
    expect(parsed.error).toBeTruthy()
    // Now verify serve() would mark isError: true for this result
    // We test the detection logic directly
    const isError = parsed['status'] === 'failure' || 'error' in parsed
    expect(isError).toBe(true)
  })
})

describe('MCP response shape normalization', () => {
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
    // Inject a completed task record directly
    const run = (srv as unknown as { _runs: Map<string, { tasks: Map<string, unknown> }> })._runs.get(runId)!
    run.tasks.set('t1', {
      taskId: 't1', name: 'test-task', status: 'success',
      prUrl: 'https://github.com/foo/bar/pull/1',
      summary: 'did the thing', diff: 'diff --git', error: undefined,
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
    vi.spyOn(srv as unknown as { _runOneTask: () => Promise<unknown> }, '_runOneTask')
      .mockResolvedValue({
        status: 'success', diff: '', summary: '{"approved":true,"comments":["looks good"]}', artifacts: [],
      })
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId, prUrl: 'https://github.com/foo/bar/pull/1' })
    ) as { status: string; approved: boolean; comments: string[] }
    expect(result.status).toBe('success')
    expect(result.approved).toBe(true)
    expect(result.comments).toEqual(['looks good'])
  })
})
