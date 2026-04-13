import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'

vi.mock('../../src/runtime/harness', () => ({
  Harness: vi.fn().mockImplementation(() => ({
    run: vi.fn().mockResolvedValue({
      status: 'success',
      diff: 'diff --git a/test.txt...',
      summary: 'wrote test.txt',
      artifacts: [],
    }),
  })),
}))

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
  GeminiAgent: vi.fn().mockImplementation(() => ({
    name: 'gemini',
    available: vi.fn().mockResolvedValue(true),
  })),
}))

vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
}))

describe('ChanakayaStdioServer', () => {
  let server: ChanakayaStdioServer

  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('start_run returns a runId', async () => {
    const result = await server.handleTool('start_run', { intent: 'build a feature' })
    const parsed = JSON.parse(result)
    expect(parsed.runId).toBeTruthy()
    expect(typeof parsed.runId).toBe('string')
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
})