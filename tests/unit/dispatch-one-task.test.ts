import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { Session } from '../../src/runtime/session'

const makeAgent = (name = 'gemini') => ({ name, available: vi.fn().mockResolvedValue(true) })
const makeSelectAgent = (agentName = 'gemini') =>
  vi.fn().mockResolvedValue(makeAgent(agentName))

describe('dispatchOneTask — task:decision payload (P40.9)', () => {
  it('emits task:decision with worktree_root and worktree_branch', async () => {
    const emittedPayloads: Array<{ taskId: string; payload: Record<string, unknown> }> = []
    const mockBus = {
      emitTask: vi.fn((event: string, taskId: string, payload: Record<string, unknown>) => {
        if (event === 'task:decision') {
          emittedPayloads.push({ taskId, payload })
        }
      }),
    }
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox-wt',
      branch: 'chanakya/run1/task1',
    })
    await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'auto', baseBranch: 'main',
      bus: mockBus as any,
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent('gemini') as any,
    })

    expect(emittedPayloads).toHaveLength(1)
    const payload = emittedPayloads[0].payload
    expect(typeof payload.worktree_root).toBe('string')
    expect(payload.worktree_root).toBeTruthy()
    expect(typeof payload.worktree_branch).toBe('string')
    expect(payload.worktree_branch).toBeTruthy()
    expect(String(payload.worktree_branch)).toMatch(/^chanakya\//)
  })
})

describe('dispatchOneTask — config loading (T7 regression)', () => {
  let tmpHome: string

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-dispatch-'))
    process.env.CHANAKYA_HOME = tmpHome
  })

  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(tmpHome, { recursive: true, force: true })
  })

  it('passes loaded config (not {}) to _selectAgent when config.json is absent', async () => {
    // No config.json written — loadChanakyaConfig should return {} and NOT throw.
    const selectAgentSpy = vi.fn().mockResolvedValue(makeAgent())
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox',
      branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'fix the login page',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentSpy as any,
    })
    expect(result.status).toBe('success')
    // _selectAgent was called with an object where config is {} (no intents map) — not with a
    // thrown unknown-intent error.
    expect(selectAgentSpy).toHaveBeenCalledOnce()
    const callCtx = selectAgentSpy.mock.calls[0][2]
    // config should be {} when no config.json exists
    expect(callCtx.config).toEqual({})
  })

  it('passes populated config to _selectAgent when config.json exists', async () => {
    const myConfig = { intents: { coding: { benchCategories: ['coding'] } } }
    await fs.writeFile(path.join(tmpHome, 'config.json'), JSON.stringify(myConfig), 'utf-8')

    const selectAgentSpy = vi.fn().mockResolvedValue(makeAgent())
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox',
      branch: 'feat/x',
    })
    await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'coding',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentSpy as any,
    })
    const callCtx = selectAgentSpy.mock.calls[0][2]
    expect(callCtx.config).toEqual(myConfig)
  })
})

describe('dispatchOneTask — C1 task:decision JSONL routing', () => {
  let tmpDir: string
  let originalCwd: string
  let originalEventsDir: string | undefined

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-jsonl-test-'))
    originalCwd = process.cwd()
    originalEventsDir = process.env.CHANAKYA_EVENTS_DIR
    // Route JSONL writes to tmpDir so they don't pollute the real .chanakya dir
    process.env.CHANAKYA_EVENTS_DIR = path.join(tmpDir, 'events')
  })

  afterEach(async () => {
    process.chdir(originalCwd)
    if (originalEventsDir === undefined) {
      delete process.env.CHANAKYA_EVENTS_DIR
    } else {
      process.env.CHANAKYA_EVENTS_DIR = originalEventsDir
    }
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('writes task:decision with worktree_root and worktree_branch to JSONL on disk', async () => {
    const runId = 'test-jsonl-run-c1'
    const taskId = 'test-jsonl-task-c1'

    // Construct a real Session instance — it will write to CHANAKYA_EVENTS_DIR/<runId>.jsonl
    const session = new Session(runId, taskId)

    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/wt-c1-root',
      branch: 'chanakya/test-jsonl-run-c1/test-jsonl-task-c1',
    })

    await dispatchOneTask({
      runId,
      taskId,
      name: 'C1 integration task',
      intent: 'test JSONL routing',
      agentType: 'auto',
      baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent('gemini') as any,
      _sessionFactory: () => session,
    })

    // Read the JSONL file from disk
    const jsonlFile = path.join(tmpDir, 'events', `${runId}.jsonl`)
    expect(fsSync.existsSync(jsonlFile)).toBe(true)

    const lines = fsSync.readFileSync(jsonlFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))

    const decisionLine = lines.find((e: any) => e.type === 'task:decision')
    expect(decisionLine).toBeDefined()
    expect(typeof decisionLine.payload.worktree_root).toBe('string')
    expect(decisionLine.payload.worktree_root).toBeTruthy()
    expect(typeof decisionLine.payload.worktree_branch).toBe('string')
    expect(String(decisionLine.payload.worktree_branch)).toMatch(/^chanakya\//)
  })
})

describe('dispatchOneTask — single-attempt happy path', () => {
  it('returns success + diff + summary on harness success', async () => {
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue('--- a/foo\n+++ b/foo\n'),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox',
      branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'gemini', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent() as any,
    })
    expect(result.status).toBe('success')
    expect(result.diff).toContain('+++ b/foo')
    expect(result.prUrl).toBe('https://pr-url')
    // Single attempt — decisionChain has exactly one entry
    expect(result.decisionChain).toHaveLength(1)
    expect(result.decisionChain![0].agent).toBe('gemini')
    // harness.run called exactly once — no extra retries
    expect(harness.run).toHaveBeenCalledTimes(1)
  })

  it('skips commit/push/PR when publishMode=none', async () => {
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'researched it', artifacts: [] }) }
    const commitAll = vi.fn().mockResolvedValue(undefined)
    const push = vi.fn().mockResolvedValue(undefined)
    const createPR = vi.fn().mockResolvedValue('https://pr-url')
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll,
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push,
      createPR,
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox',
      branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't-no-pr',
      name: 'research-task',
      intent: 'investigate flaky tests',
      agentType: 'gemini',
      baseBranch: 'main',
      publishMode: 'none',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent() as any,
    })

    expect(result.status).toBe('success')
    expect(result.prUrl).toBeUndefined()
    expect(commitAll).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(createPR).not.toHaveBeenCalled()
  })

  it('forwards effort, intentCategory, and constraints to _selectAgent', async () => {
    const selectAgentSpy = vi.fn().mockResolvedValue(makeAgent())
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox', branch: 'feat/x',
    })
    await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'plan a sharding strategy',
      agentType: 'auto', baseBranch: 'main',
      effort: 'max',
      intentCategory: 'reasoning',
      constraints: { maxInputPricePerM: 50, maxOutputPricePerM: 200 },
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentSpy as any,
    })
    expect(selectAgentSpy).toHaveBeenCalledOnce()
    const callCtx = selectAgentSpy.mock.calls[0][2]
    expect(callCtx.intent).toBe('reasoning')
    expect(callCtx.effort).toBe('max')
    expect(callCtx.constraints).toEqual({ maxInputPricePerM: 50, maxOutputPricePerM: 200 })
  })

  it('defaults to effort=medium and intent=coding when not provided', async () => {
    const selectAgentSpy = vi.fn().mockResolvedValue(makeAgent())
    const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn().mockResolvedValue(undefined),
      diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://pr-url'),
      remove: vi.fn().mockResolvedValue(undefined),
      root: '/tmp/sandbox', branch: 'feat/x',
    })
    await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'rename a thing',
      agentType: 'auto', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: selectAgentSpy as any,
    })
    const callCtx = selectAgentSpy.mock.calls[0][2]
    expect(callCtx.effort).toBe('medium')
    expect(callCtx.intent).toBe('coding')
    expect(callCtx.constraints).toBeUndefined()
  })

  it('returns failure on harness failure, removes sandbox', async () => {
    const harness = { run: vi.fn().mockResolvedValue({ status: 'failure', summary: 'boom', artifacts: [] }) }
    const remove = vi.fn().mockResolvedValue(undefined)
    const sandboxFactory = vi.fn().mockResolvedValue({
      commitAll: vi.fn(), diffSinceBase: vi.fn().mockResolvedValue(''),
      push: vi.fn(), createPR: vi.fn(), remove, root: '/tmp/sandbox', branch: 'feat/x',
    })
    const result = await dispatchOneTask({
      runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
      agentType: 'gemini', baseBranch: 'main',
      _harness: harness as any,
      _sandboxFactory: sandboxFactory as any,
      _selectAgent: makeSelectAgent() as any,
    })
    expect(result.status).toBe('failure')
    expect(remove).toHaveBeenCalled()
  })
})

describe('dispatchOneTask --adapter-tier=sdk routing', () => {
  it('routes sdk tier through adapter, not CLI harness', async () => {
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
    const harness = { run: vi.fn() }

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'smoke',
      intent: 'do nothing',
      agentType: 'opencode',
      baseBranch: 'main',
      adapterTier: 'sdk',
      publishMode: 'none',
      _adapterFactory: () => mockAdapter,
      _harness: harness as any,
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
    // harness.run should NOT be called — adapter path handles this
    expect(harness.run).not.toHaveBeenCalled()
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
      adapterTier: 'sdk',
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
    // MCP server should be stopped after adapter finishes
    expect(fakeMcpStop).toHaveBeenCalled()
  })

  it('cancels the adapter on idle watchdog timeout', async () => {
    let cancelled = false
    const adapterCancel = vi.fn(async () => {
      cancelled = true
    })
    const adapterStart = vi.fn(async function* () {
      // Hang 300ms without yielding — forces 50ms idle watchdog to fire first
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
        adapterTier: 'sdk',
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

describe('dispatchOneTask — codex sdk-tier routing (T7)', () => {
  it('routes codex + adapterTier=sdk through CodexAgentAdapter', async () => {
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
      adapterTier: 'sdk',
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
