import { describe, it, expect, vi, afterEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { Session } from '../../src/runtime/session'

// Mock SQLite to avoid foreign key constraints + DB side effects in unit tests
vi.mock('../../src/memory/sqlite', () => ({
  insertTokenUsage: vi.fn(),
  appendEvent: vi.fn(),
}))

// Helper: build a minimal sandbox stub that the dispatch path can use without
// touching the real filesystem.
function mkSandboxStub() {
  return {
    root: '/tmp/test-sandbox',
    branch: 'test',
    diffSinceBase: async () => '',
    remove: async () => {},
    commitAll: async () => {},
    push: async () => {},
    createPR: async () => 'http://pr',
    hasCommitsBeyondBase: () => false,
    hasUncommittedChanges: () => false,
    currentBranch: () => 'test',
    remoteBranchUrl: () => null,
  } as any
}

describe('dispatchOneTask emits task_failed_max_turns alongside task_complete', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('emits both task_failed_max_turns AND task_complete when adapter yields done with summary="max turns reached"', async () => {
    // Mirror the antigravity adapter's behavior on turn-budget exhaustion:
    // see src/agents/adapters/antigravity.ts:146 — it yields
    // `{ type: 'done', summary: 'max turns reached' }` when runAgent returns done=false.
    const mockAdapter = {
      name: 'antigravity',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: vi.fn().mockResolvedValue(undefined),
      start: async function* () {
        yield { type: 'agent_init_started' }
        yield { type: 'agent_init_ok' }
        yield { type: 'done', summary: 'max turns reached' }
      },
    }

    const session = new Session('r-mt', 't-mt')
    const appendSpy = vi.spyOn(session, 'append').mockImplementation(() => {})
    const markCompleteSpy = vi.spyOn(session, 'markComplete').mockImplementation(() => {})

    const result = await dispatchOneTask({
      runId: 'r-mt',
      taskId: 't-mt',
      name: 'max-turns-test',
      intent: 'exercise turn-budget exhaustion path',
      agentType: 'antigravity',
      baseBranch: 'main',
      publishMode: 'none',
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'antigravity', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    // Dispatch still resolves as success — the new event is additive, not replacing.
    expect(result.status).toBe('success')
    expect(result.summary).toBe('max turns reached')

    // Assert the structural event landed.
    const maxTurnsCall = appendSpy.mock.calls.find(
      ([type]) => type === 'task_failed_max_turns',
    )
    expect(maxTurnsCall).toBeDefined()

    // Payload preserves the original summary string for traceability.
    expect(maxTurnsCall?.[1]).toMatchObject({
      taskId: 't-mt',
      summary: 'max turns reached',
    })
    expect((maxTurnsCall?.[1] as { ts?: string }).ts).toEqual(expect.any(String))

    // Assert task_complete still fires (additive contract).
    expect(markCompleteSpy).toHaveBeenCalledWith('max turns reached')
  })

  it('does NOT emit task_failed_max_turns on a normal done event with non-matching summary', async () => {
    const mockAdapter = {
      name: 'antigravity',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: vi.fn().mockResolvedValue(undefined),
      start: async function* () {
        yield { type: 'agent_init_started' }
        yield { type: 'agent_init_ok' }
        yield { type: 'done', summary: 'ok' }
      },
    }

    const session = new Session('r-ok', 't-ok')
    const appendSpy = vi.spyOn(session, 'append').mockImplementation(() => {})
    const markCompleteSpy = vi.spyOn(session, 'markComplete').mockImplementation(() => {})

    const result = await dispatchOneTask({
      runId: 'r-ok',
      taskId: 't-ok',
      name: 'normal-done-test',
      intent: 'exercise normal completion path',
      agentType: 'antigravity',
      baseBranch: 'main',
      publishMode: 'none',
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'antigravity', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    expect(result.status).toBe('success')
    expect(markCompleteSpy).toHaveBeenCalledWith('ok')

    const maxTurnsCall = appendSpy.mock.calls.find(
      ([type]) => type === 'task_failed_max_turns',
    )
    expect(maxTurnsCall).toBeUndefined()
  })
})
