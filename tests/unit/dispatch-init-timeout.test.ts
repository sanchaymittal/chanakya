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

// Use a short, env-overridden init timeout so tests run quickly without
// fake timers (vitest fake timers interact poorly with async generators
// and the adapter.start microtask boundary).
const FAST_INIT_MS = 200

describe('dispatchOneTask init timeout (B2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('Case A: adapter never yields agent_init_ok within timeout → timer fires → cancel + markFailed', async () => {
    vi.stubEnv('CHANAKYA_AGENT_INIT_TIMEOUT_MS', String(FAST_INIT_MS))

    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: cancelSpy,
      start: async function* (args: any) {
        yield { type: 'agent_init_started' }
        // Wait for the abort signal — when init timer fires, ac.abort() runs;
        // we resolve (don't reject) so the for-await exits cleanly.
        await new Promise<void>(resolve => {
          if (args.signal?.aborted) {
            resolve()
            return
          }
          args.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    }

    const session = new Session('r1', 't1')
    const appendSpy = vi.spyOn(session, 'append').mockImplementation(() => {})
    const markFailedSpy = vi.spyOn(session, 'markFailed').mockImplementation(() => {})

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'test',
      intent: 'test',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'codex', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    expect(cancelSpy).toHaveBeenCalled()
    expect(result.status).toBe('failure')
    expect(result.summary).toContain(`init timeout (${Math.round(FAST_INIT_MS / 1000)}s)`)
    expect(markFailedSpy).toHaveBeenCalledWith(expect.stringContaining('init timeout'))

    // F4: timeout path emits `agent_init_failed` (not `agent_error`)
    const initFailedCall = appendSpy.mock.calls.find(
      ([type]) => type === 'agent_init_failed'
    )
    expect(initFailedCall).toBeDefined()
    expect(initFailedCall?.[1]).toMatchObject({
      reason: expect.stringContaining('init timeout'),
    })

    // No spurious `agent_error` from the timeout path (was the pre-fix behavior).
    const agentErrorCall = appendSpy.mock.calls.find(
      ([type]) => type === 'agent_error'
    )
    expect(agentErrorCall).toBeUndefined()
  }, 10_000)

  it('Case B: adapter yields agent_init_ok before timeout → init timer cleared → no cancel', async () => {
    vi.stubEnv('CHANAKYA_AGENT_INIT_TIMEOUT_MS', String(FAST_INIT_MS))

    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: cancelSpy,
      start: async function* () {
        yield { type: 'agent_init_started' }
        yield { type: 'agent_init_ok' }
        yield { type: 'done', summary: 'all good' }
      },
    }

    const session = new Session('r1', 't1')
    const appendSpy = vi.spyOn(session, 'append').mockImplementation(() => {})
    const markCompleteSpy = vi.spyOn(session, 'markComplete').mockImplementation(() => {})

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'test',
      intent: 'test',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'codex', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    expect(result.status).toBe('success')
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(markCompleteSpy).toHaveBeenCalledWith('all good')

    // No `agent_init_failed` event was appended.
    const initFailedCall = appendSpy.mock.calls.find(
      ([type]) => type === 'agent_init_failed'
    )
    expect(initFailedCall).toBeUndefined()

    // Both init-pre-ok session events WERE appended.
    expect(appendSpy.mock.calls.some(([t]) => t === 'agent_init_started')).toBe(true)
    expect(appendSpy.mock.calls.some(([t]) => t === 'agent_init_ok')).toBe(true)

    // Wait past the init-timeout window to ensure no late timer fires.
    await new Promise(r => setTimeout(r, FAST_INIT_MS * 2))
    expect(cancelSpy).not.toHaveBeenCalled()
  }, 10_000)
})
