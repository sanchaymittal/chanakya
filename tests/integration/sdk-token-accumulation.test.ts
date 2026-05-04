import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { getRunTokenSummary, closeDb, createRun } from '../../src/memory/sqlite'
import type { AgentAdapter, AgentEvent } from '../../src/agents/adapter'

describe('SDK Token Accumulation (Track B)', () => {
  const runId = uuidv4()
  const taskId = uuidv4()

  beforeEach(() => {
    // Ensure run exists in DB for foreign key constraint
    createRun(runId, 'test sdk tokens')
  })

  afterAll(() => {
    closeDb()
  })

  it('accumulates usage events and persists to token_usage table', async () => {
    const mockAdapter: AgentAdapter = {
      name: 'opencode',
      supportedModels: () => ['opencode/opencode-zen'],
      quota: async () => ({ remaining: 'unknown', healthy: true }),
      async *start() {
        yield { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 10 }
        yield { type: 'usage', inputTokens: 200, outputTokens: 100, cachedTokens: 20 }
        yield { type: 'done', summary: 'all done' }
      },
      cancel: async () => {},
    }

    const mockAdapterFactory = vi.fn().mockReturnValue(mockAdapter)
    const mockMcpServer = {
      start: vi.fn().mockResolvedValue({ url: 'http://localhost:8080' }),
      stop: vi.fn().mockResolvedValue(undefined),
    }
    const mockMcpServerFactory = vi.fn().mockReturnValue(mockMcpServer)

    const result = await dispatchOneTask({
      runId,
      taskId,
      name: 'test-task',
      intent: 'accumulate tokens',
      agentType: 'opencode',
      baseBranch: 'main',
      _adapterFactory: mockAdapterFactory,
      _mcpServerFactory: mockMcpServerFactory,
      // Mock Sandbox to avoid real git calls
      _sandboxFactory: async (r, t, b) => ({
        root: '/tmp/fake',
        branch: 'fake-branch',
        remove: async () => {},
        diffSinceBase: async () => 'fake-diff',
        commitAll: async () => {},
        push: async () => {},
        createPR: async () => 'http://pr/1',
        currentBranch: () => 'fake-branch',
      } as any),
    })

    expect(result.status).toBe('success')
    expect(result.summary).toBe('all done')

    const summary = getRunTokenSummary(runId)
    expect(summary).not.toBeNull()
    // 100+200 = 300, 50+100 = 150, 10+20 = 30
    expect(summary!.input_tokens).toBe(300)
    expect(summary!.output_tokens).toBe(150)
    expect(summary!.cached_tokens).toBe(30)
    expect(summary!.by_source[0].source).toBe('sdk:opencode')
  })
})
