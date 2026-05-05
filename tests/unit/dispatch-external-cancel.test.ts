/**
 * dispatchOneTask honors the `signal` field from DispatchOneTaskInput by
 * forwarding aborts to the local AbortController and invoking
 * `adapter.cancel()`. This is the wiring used by `RunCoordinator.cancel()`
 * to actually shut down the in-flight SDK call (cancel v2).
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { Session } from '../../src/runtime/session'

vi.mock('../../src/memory/sqlite', () => ({
  insertTokenUsage: vi.fn(),
  appendEvent: vi.fn(),
}))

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

describe('dispatchOneTask — external cancel signal (cancel v2 wiring)', () => {
  afterEach(() => vi.clearAllMocks())

  it('aborts the AC and calls adapter.cancel() when the external signal aborts mid-iteration', async () => {
    const cancelFn = vi.fn().mockResolvedValue(undefined)
    let abortObserved: AbortSignal | undefined

    const mockAdapter = {
      name: 'mock',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: cancelFn,
      start: async function* (args: { signal?: AbortSignal }) {
        abortObserved = args.signal
        yield { type: 'agent_init_started' }
        yield { type: 'agent_init_ok' }
        // Park forever unless the caller aborts the signal
        await new Promise<void>((resolve) => {
          if (args.signal?.aborted) return resolve()
          args.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
      },
    }

    const session = new Session('r-cv2', 't-cv2')
    vi.spyOn(session, 'append').mockImplementation(() => {})
    vi.spyOn(session, 'markComplete').mockImplementation(() => {})

    const ac = new AbortController()
    const dispatchPromise = dispatchOneTask({
      runId: 'r-cv2',
      taskId: 't-cv2',
      name: 'cancel-v2-test',
      intent: 'exercise external cancel',
      agentType: 'mock',
      baseBranch: 'main',
      publishMode: 'none',
      signal: ac.signal,
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'mock', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    // Give the iterator a tick to reach the parked state
    await new Promise(r => setTimeout(r, 10))
    expect(abortObserved).toBeDefined()
    expect(cancelFn).not.toHaveBeenCalled()

    ac.abort()

    const result = await dispatchPromise
    expect(cancelFn).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('failure')
  })

  it('short-circuits retry loop when the external signal is already aborted before dispatch starts', async () => {
    const cancelFn = vi.fn().mockResolvedValue(undefined)
    const startFn = vi.fn()

    const mockAdapter = {
      name: 'mock',
      supportedModels: () => ['m1'],
      quota: async () => ({ healthy: true, remaining: 'unknown' }),
      cancel: cancelFn,
      start: startFn,
    }

    const session = new Session('r-pre', 't-pre')
    vi.spyOn(session, 'append').mockImplementation(() => {})

    const ac = new AbortController()
    ac.abort()

    const result = await dispatchOneTask({
      runId: 'r-pre',
      taskId: 't-pre',
      name: 'pre-aborted',
      intent: 'pre-aborted dispatch',
      agentType: 'mock',
      baseBranch: 'main',
      publishMode: 'none',
      signal: ac.signal,
      _sandboxFactory: async () => mkSandboxStub(),
      _selectAgent: async () => ({ name: 'mock', model: 'm1' }) as any,
      _sessionFactory: () => session,
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://mcp' }),
        stop: async () => {},
      }),
    })

    // Short-circuit: adapter was never constructed/started. No cancel needed.
    expect(startFn).not.toHaveBeenCalled()
    expect(cancelFn).not.toHaveBeenCalled()
    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/cancelled/i)
  })
})
