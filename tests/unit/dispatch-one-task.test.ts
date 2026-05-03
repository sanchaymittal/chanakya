import { describe, it, expect, vi } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

describe('dispatchOneTask SDK routing', () => {
  it('routes through SDK adapter', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'thought', text: 'planning' }
      yield { type: 'done', summary: 'opened PR https://github.com/owner/repo/pull/1' }
    })
    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['anthropic/claude-haiku-4-5'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'smoke',
      intent: 'do nothing',
      agentType: 'opencode',
      baseBranch: 'main',
      publishMode: 'none',
      _adapterFactory: () => mockAdapter,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox',
        branch: 'feat/smoke',
        diffSinceBase: async () => '',
        remove: async () => {},
        push: async () => {},
        createPR: async () => 'https://github.com/owner/repo/pull/1',
        commitAll: async () => {},
        commitAllowlisted: () => {},
        hasCommitsBeyondBase: () => true,
        hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/smoke',
        remoteBranchUrl: () => null,
      })) as any,
    })

    expect(adapterStart).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('success')
  })

  it('passes chanakya MCP server URL into adapter.start', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done', summary: '' }
    })
    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }
    const fakeMcpStart = vi.fn(async () => ({ url: 'http://127.0.0.1:54321/mcp' }))
    const fakeMcpStop = vi.fn(async () => {})
    const fakeMcpServer = { start: fakeMcpStart, stop: fakeMcpStop }

    await dispatchOneTask({
      runId: 'r2',
      taskId: 't2',
      name: 'smoke',
      intent: 'x',
      agentType: 'opencode',
      baseBranch: 'main',
      publishMode: 'none',
      _adapterFactory: () => mockAdapter,
      _mcpServerFactory: () => fakeMcpServer,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox',
        branch: 'feat/x',
        diffSinceBase: async () => '',
        remove: async () => {},
        push: async () => {},
        createPR: async () => '',
        commitAll: async () => {},
        commitAllowlisted: () => {},
        hasCommitsBeyondBase: () => false,
        hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x',
        remoteBranchUrl: () => null,
      })) as any,
    })

    expect(fakeMcpStart).toHaveBeenCalled()
    expect(adapterStart).toHaveBeenCalledWith(expect.objectContaining({
      mcpServerUrl: 'http://127.0.0.1:54321/mcp',
    }))
    expect(fakeMcpStop).toHaveBeenCalled()
  })

  it('cancels the adapter on idle watchdog timeout', async () => {
    let cancelled = false
    const adapterCancel = vi.fn(async () => {
      cancelled = true
    })
    const adapterStart = vi.fn(async function* () {
      await new Promise(r => setTimeout(r, 300))
      if (!cancelled) yield { type: 'done' as const, summary: '' }
    })
    const mockAdapter = {
      name: 'opencode',
      supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: adapterCancel,
    }

    const prevIdle = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = '50'
    try {
      await dispatchOneTask({
        runId: 'r3',
        taskId: 't3',
        name: 'cancel',
        intent: 'x',
        agentType: 'opencode',
        baseBranch: 'main',
        publishMode: 'none',
        _adapterFactory: () => mockAdapter,
        _mcpServerFactory: () => ({ start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }), stop: async () => {} }),
        _sandboxFactory: vi.fn(async () => ({
          root: '/tmp', branch: 'feat/x', diffSinceBase: async () => '', remove: async () => {},
          push: async () => {}, createPR: async () => '', commitAll: async () => {},
          commitAllowlisted: () => {}, hasCommitsBeyondBase: () => false,
          hasUncommittedChanges: () => false, currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
        })) as any,
      })
    } finally {
      if (prevIdle === undefined) delete process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
      else process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = prevIdle
    }

    expect(adapterCancel).toHaveBeenCalled()
  })
})

describe('dispatchOneTask — codex SDK routing (T7)', () => {
  it('routes codex through CodexAgentAdapter', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'message' as const, text: 'planning' }
      yield { type: 'done' as const, summary: '' }
    })
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['gpt-5'], // CI-allow-literal
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }
    const result = await dispatchOneTask({
      runId: 'r-codex', taskId: 't-codex', name: 'smoke', intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'codex', model: 'gpt-5' }) as any,
      _adapterFactory: (name: string) => {
        if (name !== 'codex') throw new Error(`expected codex, got ${name}`)
        return mockAdapter as any
      },
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/codex-x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => 'https://github.com/example/pr/1',
        commitAll: async () => {}, commitAllowlisted: () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/codex-x', remoteBranchUrl: () => null,
      })) as any,
    })
    expect(adapterStart).toHaveBeenCalled()
    expect(result.status).toBe('success')
  })
})
