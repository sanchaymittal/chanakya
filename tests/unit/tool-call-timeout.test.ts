/**
 * Per-tool-call timeout watchdog tests.
 *
 * Background: ~2.5% of real chanakya runs stall mid `tool_call` — the worker
 * invoked a tool but never received the matching `tool_result`. The pre-existing
 * idle watchdog (which fires on prolonged silence) misses this because the
 * connection stays open while a slow tool runs.
 *
 * The fix arms a setTimeout per `tool_call.callId`; cleared on the matching
 * `tool_result`. On expiry the dispatch loop:
 *   - emits a `tool_call_timeout` event
 *   - aborts the AbortController + cancels the adapter
 *   - flows through the existing failure path → run marked failed with
 *     reason "tool call exceeded timeout"
 *
 * We use `vi.useFakeTimers()` for deterministic time control and pin
 * `agentType: 'codex'` so SDK_ONLY_ADAPTERS short-circuits the cascade
 * after attempt 1 (otherwise MAX_ATTEMPTS=3 would re-run the timeout
 * three times and require 3× advanceTimersByTimeAsync).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

vi.mock('../../src/runtime/git-utils', () => ({
  currentRepoUrlPrefix: vi.fn(),
}))

function fakeSandbox() {
  return vi.fn(async () => ({
    root: '/tmp/sandbox',
    branch: 'feat/timeout-test',
    diffSinceBase: async () => '',
    remove: async () => {},
    push: async () => {},
    createPR: async () => '',
    commitAll: async () => {},
    hasCommitsBeyondBase: () => false,
    hasUncommittedChanges: () => false,
    currentBranch: () => 'feat/timeout-test',
    remoteBranchUrl: () => null,
  })) as any
}

interface SessionEventCapture {
  type: string
  payload: unknown
}

function fakeSessionFactory(captured: SessionEventCapture[]): any {
  return (runId: string, taskId: string, _bus?: any) => {
    let _complete = false
    return {
      runId,
      taskId,
      threadId: taskId,
      sessionId: `${runId}:${taskId}`,
      append(type: string, payload: unknown) {
        captured.push({ type, payload })
        if (type === 'task_complete' || type === 'task_failed') {
          _complete = true
        }
      },
      markComplete(summary: string) {
        if (_complete) return
        _complete = true
        captured.push({ type: 'task_complete', payload: { taskId, summary } })
      },
      markFailed(reason: string) {
        if (_complete) return
        _complete = true
        captured.push({ type: 'task_failed', payload: { reason } })
      },
      isComplete: () => _complete,
      isFailed: () => false,
    }
  }
}

describe('per-tool-call timeout watchdog', () => {
  let prevEnv: string | undefined
  let prevIdle: string | undefined

  beforeEach(() => {
    prevEnv = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
    prevIdle = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    // Push the idle watchdog out of the way so it does not race the
    // tool-call timer. The idle interval polls every 100ms (lastActivity
    // re-stamps on each event); we want only the tool-call timer to fire.
    process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = '600000'
  })

  afterEach(() => {
    vi.useRealTimers()
    if (prevEnv === undefined) delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
    else process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = prevEnv
    if (prevIdle === undefined) delete process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    else process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = prevIdle
  })

  it('(A) tool_call followed by matching tool_result within timeout — clear-path verified by advancing across the 60s window', async () => {
    // Critical: this test must FAIL if `clearTimeout(t)` is removed from the
    // tool_result handler in dispatch-one-task.ts. To do that the adapter
    // generator gates each yield on an external promise so the test body
    // can interleave time advancement between yields:
    //   1. yield tool_call → arm 60s timer
    //   2. advance 30s (within the window)
    //   3. yield tool_result → must clear the timer
    //   4. advance 31s (past the original 60s deadline from step 1)
    //   5. yield done → assert no tool_call_timeout was emitted
    // If clearTimeout is removed, the timer left over from step 1 fires
    // somewhere between steps 4–5 and the assertions fail.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
    const TIMEOUT_MS = 60_000
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(TIMEOUT_MS)

    let releaseToolResult!: () => void
    const toolResultGate = new Promise<void>((r) => { releaseToolResult = r })
    let releaseDone!: () => void
    const doneGate = new Promise<void>((r) => { releaseDone = r })

    const adapterStart = vi.fn(async function* () {
      // PR #343 added a 30s init watchdog that fires unless `agent_init_ok`
      // arrives first. Yield init events up-front so the per-tool-call timer
      // (this test's contract) is the only one in flight.
      yield { type: 'agent_init_started' as const }
      yield { type: 'agent_init_ok' as const }
      yield { type: 'tool_call' as const, name: 'Bash', args: { cmd: 'ls' }, callId: 'c1' }
      await toolResultGate
      yield { type: 'tool_result' as const, callId: 'c1', result: 'ok' }
      await doneGate
      yield { type: 'done' as const, summary: 'finished' }
    })
    const adapterCancel = vi.fn(async () => {})
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['gpt-5'], // CI-allow-literal
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: adapterCancel,
    }

    const captured: SessionEventCapture[] = []
    const dispatchPromise = dispatchOneTask({
      runId: 'r-tt-a',
      taskId: 't-tt-a',
      name: 'happy-path',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    // Step 1: drain microtasks so the dispatch path advances through its
    // many `await` hops (load config, sandbox factory, MCP server start,
    // agent_started append, enter for-await, consume the first yield) and
    // arms the per-tool-call setTimeout.
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)
    expect(captured.some((e) => e.type === 'tool_call')).toBe(true)
    expect(captured.some((e) => e.type === 'tool_call_timeout')).toBe(false)

    // Step 2: advance 30s — still within the 60s window. Timer must not fire.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(captured.some((e) => e.type === 'tool_call_timeout')).toBe(false)

    // Step 3: release the tool_result yield. The handler must clearTimeout.
    releaseToolResult()
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)
    expect(captured.some((e) => e.type === 'tool_result')).toBe(true)

    // Step 4: advance another 31s — total elapsed since tool_call is now 61s,
    // past the original 60s deadline. If clearTimeout was a no-op the timer
    // fires here and tool_call_timeout appears.
    await vi.advanceTimersByTimeAsync(31_000)
    expect(captured.some((e) => e.type === 'tool_call_timeout')).toBe(false)

    // Step 5: release the done yield and finish.
    releaseDone()
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)
    const result = await dispatchPromise

    expect(result.status).toBe('success')
    expect(adapterCancel).not.toHaveBeenCalled()

    const types = captured.map((e) => e.type)
    expect(types).toContain('tool_call')
    expect(types).toContain('tool_result')
    expect(types).not.toContain('tool_call_timeout')
    expect(types).not.toContain('task_failed')
    expect(types).toContain('task_complete')
  })

  it('(B) tool_call without matching tool_result within 60s — tool_call_timeout emitted, run marked failed', async () => {
    // Use fake timers for deterministic time control: we advance the clock
    // by exactly 60s to fire the watchdog without wall-time waits.
    //
    // toFake list intentionally excludes nextTick / queueMicrotask: async
    // generators and promise chains rely on those to advance, and the
    // dispatch path has many awaits before the for-await loop is reached.
    // Faking them deadlocks the entire dispatch.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
    const TIMEOUT_MS = 60_000
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(TIMEOUT_MS)

    let cancelled = false
    const adapterCancel = vi.fn(async () => { cancelled = true })

    // Adapter yields a tool_call then waits for the AbortSignal that the
    // tool-call watchdog will fire. The matching tool_result is never sent —
    // emulating the stuck-mid-tool_call scenario observed in 2.5% of real runs.
    const adapterStart = vi.fn(async function* (args: { signal?: AbortSignal }) {
      // PR #343 added a 30s init watchdog that fires unless `agent_init_ok`
      // arrives first. Yield init events up-front so only the per-tool-call
      // timer (this test's contract) is in flight when we advance past 60s.
      yield { type: 'agent_init_started' as const }
      yield { type: 'agent_init_ok' as const }
      yield { type: 'tool_call' as const, name: 'Bash', args: { cmd: 'sleep 99999' }, callId: 'c-stuck' }
      await new Promise<void>(resolve => {
        if (args.signal?.aborted) return resolve()
        args.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      // Generator returns after abort so the for-await loop unblocks.
    })
    const mockAdapter = {
      name: 'codex',
      supportedModels: () => ['gpt-5'], // CI-allow-literal
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart,
      cancel: adapterCancel,
    }

    const captured: SessionEventCapture[] = []
    const dispatchPromise = dispatchOneTask({
      runId: 'r-tt-b',
      taskId: 't-tt-b',
      name: 'stuck-tool-call',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    // Drain microtasks so the dispatch path advances through its many `await`
    // hops (load config, sandbox factory, MCP server start, agent_started
    // append, enter for-await, consume the first yield) and arms the
    // per-tool-call setTimeout. Each `advanceTimersByTimeAsync(0)` flushes
    // one round of pending microtasks; the loop drains the full chain.
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0)

    // Sanity: tool_call landed but timeout has not yet fired.
    expect(captured.some(e => e.type === 'tool_call')).toBe(true)
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)

    // Advance past the 60s timeout — the setTimeout callback fires, emits
    // tool_call_timeout, aborts the AbortController, and cancels the adapter.
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    const result = await dispatchPromise

    expect(cancelled).toBe(true)
    expect(adapterCancel).toHaveBeenCalled()
    expect(result.status).toBe('failure')
    expect(result.error).toBe('tool call exceeded timeout')
    expect(result.summary).toBe('tool call exceeded timeout')

    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).callId).toBe('c-stuck')
    expect((timeoutEvent!.payload as any).tool).toBe('Bash')
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(TIMEOUT_MS)

    const failed = captured.find(e => e.type === 'task_failed')
    expect(failed).toBeDefined()
    expect((failed!.payload as any).reason).toBe('tool call exceeded timeout')
  })
})
