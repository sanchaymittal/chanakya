import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { dispatchOneTask, extractRepoPrUrl, loadChanakyaConfig } from '../../src/core/dispatch-one-task'

vi.mock('../../src/runtime/git-utils', () => ({
  currentRepoUrlPrefix: vi.fn(),
}))
import { currentRepoUrlPrefix } from '../../src/runtime/git-utils'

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
      yield { type: 'agent_init_started' as const }
      yield { type: 'agent_init_ok' as const }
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
          hasCommitsBeyondBase: () => false,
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
      publishMode: 'none', // Avoid PR creation to isolate routing test
      _selectAgent: vi.fn().mockResolvedValue({ name: 'codex', model: 'gpt-5' }) as any,
      _adapterFactory: (name: string) => {
        if (name !== 'codex') throw new Error(`expected codex, got ${name}`)
        return mockAdapter as any
      },
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/codex-x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => 'https://github.com/example/pr/1',
        commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/codex-x', remoteBranchUrl: () => null,
      })) as any,
    })
    expect(adapterStart).toHaveBeenCalled()
    expect(result.status).toBe('success')
  })

  it('skips selectAgent entirely for codex (SDK-only adapter has no catalog entry)', async () => {
    // Discriminating test: ensures the SDK_ONLY_ADAPTERS bypass is active.
    // Without it, selectAgent throws "Unknown agent type 'codex'" because
    // codex is not in AGENT_CATALOG. This is the regression we're guarding.
    const selectAgentSpy = vi.fn()
    const adapterStart = vi.fn(async function* () {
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
      runId: 'r-codex-bypass', taskId: 't', name: 's', intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: selectAgentSpy as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/codex-bypass',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/codex-bypass', remoteBranchUrl: () => null,
      })) as any,
    })
    expect(selectAgentSpy).not.toHaveBeenCalled()
    expect(result.status).toBe('success')
  })

  it('short-circuits the retry loop on codex adapter failure (no fallback agent exists)', async () => {
    // SDK-only adapters have no peer to fall back to, so retrying just re-runs
    // the same failing adapter against the same failure. Loop must stop after
    // attempt 1 instead of burning 2 more sandbox creations.
    const selectAgentSpy = vi.fn()
    const failStart = vi.fn(async function* () {
      yield { type: 'error' as const, kind: 'transient', message: 'codex boom', retryable: true }
    })
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['gpt-5'], // CI-allow-literal
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: failStart,
      cancel: async () => {},
    }
    const sandboxFactory = vi.fn(async () => ({
      root: '/tmp/sandbox', branch: 'feat/codex-fail',
      diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
      createPR: async () => '', commitAll: async () => {},
      hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
      currentBranch: () => 'feat/codex-fail', remoteBranchUrl: () => null,
    })) as any
    const result = await dispatchOneTask({
      runId: 'r-codex-fail', taskId: 't', name: 's', intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: selectAgentSpy as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: sandboxFactory,
    })
    expect(result.status).toBe('failure')
    expect(failStart).toHaveBeenCalledTimes(1)
    expect(sandboxFactory).toHaveBeenCalledTimes(1)
    expect(selectAgentSpy).not.toHaveBeenCalled()
  })
})

describe('dispatchOneTask — cascade / retry-on-failure (port from dispatch-one-task-retry)', () => {
  it('retries with second adapter after first yields error; decisionChain has 2 entries; excludeAgents accumulates', async () => {
    const failStart = vi.fn(async function* () {
      yield { type: 'error' as const, kind: 'transient', message: 'first agent boom' }
    })
    const okStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'recovered on attempt 2' }
    })
    const failingAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: failStart,
      cancel: async () => {},
    }
    const successAdapter = {
      name: 'claude-code',
      supportedModels: () => ['claude-sonnet-4-6'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: okStart,
      cancel: async () => {},
    }
    const selectAgentSpy = vi.fn()
      .mockResolvedValueOnce({ name: 'gemini', model: 'gemini-3-pro' })
      .mockResolvedValueOnce({ name: 'claude-code', model: 'claude-sonnet-4-6' })

    const result = await dispatchOneTask({
      runId: 'r-cascade', taskId: 't-cascade', name: 'cascade-smoke', intent: 'do',
      agentType: 'auto',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: selectAgentSpy as any,
      _adapterFactory: (name: string) => (name === 'gemini' ? failingAdapter : successAdapter) as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/cascade',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/cascade', remoteBranchUrl: () => null,
      })) as any,
    })

    expect(result.status).toBe('success')
    expect(result.summary).toBe('recovered on attempt 2')
    // decisionChain holds one entry per attempt (2) + one trailing summary entry on success (3 total).
    expect(result.decisionChain!.length).toBeGreaterThanOrEqual(2)
    expect(result.decisionChain![0].agent).toBe('gemini')
    expect(result.decisionChain![1].agent).toBe('claude-code')
    expect(selectAgentSpy).toHaveBeenCalledTimes(2)
    expect(selectAgentSpy.mock.calls[1][2].excludeAgents).toContain('gemini')
  })
})

describe('dispatchOneTask — publishMode=pr happy path (production default)', () => {
  it('commits + pushes + opens PR when adapter yields done', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'feature implemented' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }
    const commitAll = vi.fn(async () => {})
    const push = vi.fn(async () => {})
    const createPR = vi.fn(async () => 'https://github.com/sanchaymittal/chanakya/pull/999')

    const result = await dispatchOneTask({
      runId: 'r-pr', taskId: 't-pr', name: 'pr-smoke', intent: 'add a feature',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'pr',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '+content',
        remove: async () => {},
        push,
        createPR,
        commitAll,
        hasCommitsBeyondBase: () => true, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/sanchaymittal/chanakya/pull/999')
    expect(commitAll).toHaveBeenCalled()
    expect(push).toHaveBeenCalled()
    expect(createPR).toHaveBeenCalled()
    // Lock the production sequence: commitAll → push → createPR
    const commitOrder = commitAll.mock.invocationCallOrder[0]
    const pushOrder = push.mock.invocationCallOrder[0]
    const prOrder = createPR.mock.invocationCallOrder[0]
    expect(commitOrder).toBeLessThan(pushOrder)
    expect(pushOrder).toBeLessThan(prOrder)
  })

  it('does not throw when createPR errors (smoke; extractRepoPrUrl recovery requires real git remote)', async () => {
    // Mock currentRepoUrlPrefix to enable extractRepoPrUrl to recover the URL from stderr
    vi.mocked(currentRepoUrlPrefix).mockReturnValue('https://github.com/sanchaymittal/chanakya/pull/')

    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'work done' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }
    const failingCreatePR = vi.fn(async () => {
      const err: Error & { stderr?: Buffer } = new Error('a pull request for branch X already exists')
      err.stderr = Buffer.from('https://github.com/sanchaymittal/chanakya/pull/777')
      throw err
    })

    const result = await dispatchOneTask({
      runId: 'r-recover', taskId: 't-recover', name: 'pr-recover', intent: 'x',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'pr',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '+',
        remove: async () => {}, push: async () => {},
        createPR: failingCreatePR,
        commitAll: async () => {},
        hasCommitsBeyondBase: () => true, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    // The dispatch must not throw when createPR fails — error is caught + recovery attempted.
    // When extractRepoPrUrl successfully recovers the URL from stderr, prUrl is defined and
    // the result reports success (partial success — diff exists and PR URL recovered).
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/sanchaymittal/chanakya/pull/777')
    expect(failingCreatePR).toHaveBeenCalled()

    vi.mocked(currentRepoUrlPrefix).mockReset()
  })
})

describe('dispatchOneTask — task:decision JSONL path (C1; bus.emitTask path not covered)', () => {
  it('appends task:decision event to session with attempt, agent, model, worktree fields', async () => {
    const appendSpy = vi.fn()
    const sessionFactory = vi.fn().mockReturnValue({
      sessionId: 'sess-decision',
      append: appendSpy,
      events: () => [],
      markComplete: vi.fn(),
      markFailed: vi.fn(),
    })
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'ok' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }

    await dispatchOneTask({
      runId: 'r-decision', taskId: 't-decision', name: 'decision-smoke', intent: 'x',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sessionFactory: sessionFactory as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    const decisionCalls = appendSpy.mock.calls.filter(c => c[0] === 'task:decision')
    expect(decisionCalls.length).toBeGreaterThanOrEqual(1)
    const payload = decisionCalls[0][1]
    expect(payload.taskId).toBe('t-decision')
    expect(payload.attempt).toBe(1)
    expect(payload.agent).toBe('gemini')
    expect(payload.model).toBe('gemini-3-pro')
    expect(payload.worktree_root).toBe('/tmp/sandbox')
    expect(payload.worktree_branch).toBe('feat/x')
  })

  it('writes tool_call events with {tool, input, toolKind, ts} schema (not legacy {name, args})', async () => {
    const appendSpy = vi.fn()
    const sessionFactory = vi.fn().mockReturnValue({
      sessionId: 'sess-tc-schema',
      append: appendSpy,
      events: () => [],
      markComplete: vi.fn(),
      markFailed: vi.fn(),
    })
    const adapterStart = vi.fn(async function* () {
      yield { type: 'tool_call' as const, name: 'bash', args: { command: 'ls' }, callId: 'c1' }
      yield { type: 'tool_call' as const, name: 'mcp__claude_ai_Linear__get_issue', args: {}, callId: 'c2' }
      yield { type: 'done' as const, summary: 'ok' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }
    await dispatchOneTask({
      runId: 'r-tc-schema', taskId: 't-tc-schema', name: 'tc-schema-smoke', intent: 'x',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sessionFactory: sessionFactory as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })
    const toolCalls = appendSpy.mock.calls.filter(c => c[0] === 'tool_call')
    expect(toolCalls.length).toBe(2)
    expect(toolCalls[0][1]).toMatchObject({ tool: 'bash', input: { command: 'ls' }, toolKind: 'bash' })
    expect(typeof (toolCalls[0][1] as any).ts).toBe('string')
    // legacy field names must NOT be present
    expect((toolCalls[0][1] as any).name).toBeUndefined()
    expect((toolCalls[0][1] as any).args).toBeUndefined()
    expect(toolCalls[1][1]).toMatchObject({ tool: 'mcp__claude_ai_Linear__get_issue', toolKind: 'mcp' })
  })

  it('emits task:decision through bus when bus is provided', async () => {
    const emitTaskSpy = vi.fn()
    const fakeBus = {
      emitTask: emitTaskSpy,
      emit: vi.fn(),
      on: vi.fn(),
    }
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'ok' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }

    await dispatchOneTask({
      runId: 'r-bus', taskId: 't-bus', name: 'bus-smoke', intent: 'x',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'none',
      bus: fakeBus as any,
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    expect(emitTaskSpy).toHaveBeenCalledWith('task:decision', 't-bus', expect.objectContaining({
      attempt: 1,
      agent: 'gemini',
      model: 'gemini-3-pro',
      worktree_root: '/tmp/sandbox',
      worktree_branch: 'feat/x',
    }))
  })
})

describe('dispatchOneTask — decisionChain agentType attribution', () => {
  it('records resolved agent.name (not raw agentType) in trailing decisionChain entry on success', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'ok' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }

    const result = await dispatchOneTask({
      runId: 'r-attr', taskId: 't-attr', name: 'attr-smoke', intent: 'x',
      agentType: 'auto',
      baseBranch: 'main',
      publishMode: 'none',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
        createPR: async () => '', commitAll: async () => {},
        hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    expect(result.status).toBe('success')
    const last = result.decisionChain![result.decisionChain!.length - 1]
    expect(last.agent).toBe('gemini')
    expect(last.agent).not.toBe('auto')
    expect(last.model).toBe('gemini-3-pro')
    expect(last.reason).toBe('sdk-tier')
  })

  it('records resolved agent.name in trailing decisionChain entry on publishMode=pr success', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'done' as const, summary: 'feature implemented' }
    })
    const mockAdapter = {
      name: 'gemini',
      supportedModels: () => ['gemini-3-pro'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: async () => {},
    }

    const result = await dispatchOneTask({
      runId: 'r-attr-pr', taskId: 't-attr-pr', name: 'attr-pr-smoke', intent: 'x',
      agentType: 'auto',
      baseBranch: 'main',
      publishMode: 'pr',
      _selectAgent: vi.fn().mockResolvedValue({ name: 'gemini', model: 'gemini-3-pro' }) as any,
      _adapterFactory: () => mockAdapter as any,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/x',
        diffSinceBase: async () => '+content',
        remove: async () => {}, push: async () => {},
        createPR: async () => 'https://github.com/sanchaymittal/chanakya/pull/12',
        commitAll: async () => {},
        hasCommitsBeyondBase: () => true, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
      })) as any,
    })

    expect(result.status).toBe('success')
    const last = result.decisionChain![result.decisionChain!.length - 1]
    expect(last.agent).toBe('gemini')
    expect(last.agent).not.toBe('auto')
    expect(last.reason).toBe('sdk-tier')
  })
})

describe('extractRepoPrUrl', () => {
  beforeEach(() => {
    vi.mocked(currentRepoUrlPrefix).mockReset()
  })

  it('returns matching PR URL from sources when prefix resolves', () => {
    vi.mocked(currentRepoUrlPrefix).mockReturnValue('https://github.com/sanchaymittal/chanakya/pull/')
    const stderr = 'a pull request for branch X already exists at https://github.com/sanchaymittal/chanakya/pull/777'
    expect(extractRepoPrUrl('/tmp/sandbox', stderr)).toBe('https://github.com/sanchaymittal/chanakya/pull/777')
  })

  it('rejects URLs from foreign repos (scoping by current repo prefix)', () => {
    vi.mocked(currentRepoUrlPrefix).mockReturnValue('https://github.com/sanchaymittal/chanakya/pull/')
    const stderr = 'see https://github.com/other/repo/pull/123'
    expect(extractRepoPrUrl('/tmp/sandbox', stderr)).toBeUndefined()
  })

  it('returns undefined when no remote prefix can be resolved', () => {
    vi.mocked(currentRepoUrlPrefix).mockReturnValue(undefined)
    expect(extractRepoPrUrl('/tmp/sandbox', 'https://github.com/sanchaymittal/chanakya/pull/1')).toBeUndefined()
  })

  it('searches multiple sources in order, returning first match', () => {
    vi.mocked(currentRepoUrlPrefix).mockReturnValue('https://github.com/sanchaymittal/chanakya/pull/')
    const result = extractRepoPrUrl(
      '/tmp/sandbox',
      undefined,
      'no url here',
      'pr at https://github.com/sanchaymittal/chanakya/pull/42',
      'https://github.com/sanchaymittal/chanakya/pull/99',
    )
    expect(result).toBe('https://github.com/sanchaymittal/chanakya/pull/42')
  })

  it('skips null and undefined sources', () => {
    vi.mocked(currentRepoUrlPrefix).mockReturnValue('https://github.com/sanchaymittal/chanakya/pull/')
    expect(extractRepoPrUrl('/tmp/sandbox', null, undefined)).toBeUndefined()
  })
})

describe('loadChanakyaConfig', () => {
  let tmpHome: string
  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-cfg-'))
    process.env.CHANAKYA_HOME = tmpHome
  })
  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true })
    delete process.env.CHANAKYA_HOME
  })

  it('parses config.json from CHANAKYA_HOME and returns the object', async () => {
    await fs.writeFile(path.join(tmpHome, 'config.json'), JSON.stringify({ benchProvider: { name: 'mock' } }))
    const cfg = await loadChanakyaConfig()
    expect(cfg).toEqual({ benchProvider: { name: 'mock' } })
  })

  it('returns {} when config.json is missing', async () => {
    const cfg = await loadChanakyaConfig()
    expect(cfg).toEqual({})
  })

  it('returns {} when config.json is malformed', async () => {
    await fs.writeFile(path.join(tmpHome, 'config.json'), '{ not valid json')
    const cfg = await loadChanakyaConfig()
    expect(cfg).toEqual({})
  })
})
