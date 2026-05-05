/**
 * Per-tool-call timeout override map tests.
 *
 * Covers two deferred items from PR #349 sonnet review:
 *
 * 1. DispatchOneTaskInput.toolCallTimeoutMs field — programmatic callers supply
 *    their own timeout without touching process.env (avoids the process-global
 *    mutation trap when multiple dispatchOneTask calls run in the same process).
 *
 * 2. Per-tool override map (toolCallTimeoutOverrides) — legitimately slow tools
 *    (Bash running npm install, WebSearch, large reads) can be given a longer
 *    budget; unmapped tools fall back to the base default.
 *
 * Each behaviour is tested via BOTH the DispatchOneTaskInput field path AND the
 * env-var path (CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES) to guarantee parity.
 *
 * Test structure mirrors tool-call-timeout.test.ts:
 *   - vi.useFakeTimers() for deterministic time control
 *   - agentType: 'codex' to short-circuit MAX_ATTEMPTS after 1 failure
 *   - waitFor() helper instead of a fixed 20-iter drain: polls until a
 *     predicate is satisfied so the test is robust against variable async-await
 *     hop depth (e.g. loadChanakyaConfig() I/O, sandbox factory)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'

vi.mock('../../src/runtime/git-utils', () => ({
  currentRepoUrlPrefix: vi.fn(),
}))

function fakeSandbox() {
  return vi.fn(async () => ({
    root: '/tmp/sandbox',
    branch: 'feat/override-test',
    diffSinceBase: async () => '',
    remove: async () => {},
    push: async () => {},
    createPR: async () => '',
    commitAll: async () => {},
    hasCommitsBeyondBase: () => false,
    hasUncommittedChanges: () => false,
    currentBranch: () => 'feat/override-test',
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

/**
 * Poll until `predicate()` returns true, advancing fake timers by 0ms each
 * iteration to flush pending microtasks. Throws if the predicate is still
 * unsatisfied after `maxIterations` ticks.
 *
 * Why not a fixed loop? dispatchOneTask passes through several async hops
 * before yielding `tool_call` (loadChanakyaConfig fs.readFile, sandbox
 * factory, MCP server start, adapter.start generator bootstrap). The number
 * of microtask rounds varies by test order and system I/O latency. A fixed
 * 20-iter drain is sufficient on a fast machine but can race on CI; waitFor
 * drains exactly as many ticks as needed and no more.
 */
async function waitFor(predicate: () => boolean, maxIterations = 1000): Promise<void> {
  for (let i = 0; i < maxIterations; i++) {
    await vi.advanceTimersByTimeAsync(0)
    // Drain macro-task queue items that advanceTimersByTimeAsync(0) doesn't flush.
    // setImmediate is NOT in the toFake list so it remains real and yields to
    // Node's check-phase queue, allowing async I/O and resolved-Promise callbacks
    // that are queued as macro-tasks to complete before the next predicate check.
    await new Promise(r => setImmediate(r))
    if (predicate()) return
  }
  throw new Error('waitFor: predicate never satisfied after ' + maxIterations + ' iterations')
}

/** Build a mock adapter that yields init events, then a tool_call that waits for abort. */
function makeStuckAdapter(toolName: string) {
  const adapterCancel = vi.fn(async () => {})
  const adapterStart = vi.fn(async function* (args: { signal?: AbortSignal }) {
    yield { type: 'agent_init_started' as const }
    yield { type: 'agent_init_ok' as const }
    yield { type: 'tool_call' as const, name: toolName, args: {}, callId: `c-${toolName}` }
    await new Promise<void>(resolve => {
      if (args.signal?.aborted) return resolve()
      args.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
  })
  const mockAdapter = {
    name: 'codex',
    supportedModels: () => ['gpt-5'], // CI-allow-literal
    quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
    start: adapterStart,
    cancel: adapterCancel,
  }
  return { mockAdapter, adapterCancel }
}

describe('per-tool-call timeout override map', () => {
  let prevTimeout: string | undefined
  let prevIdle: string | undefined
  let prevOverrides: string | undefined
  let prevHome: string | undefined

  beforeEach(() => {
    prevTimeout = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
    prevIdle = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    prevOverrides = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
    prevHome = process.env.CHANAKYA_HOME
    // Push the idle watchdog far out so it cannot race the tool-call timer.
    process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = '600000'
    // Point CHANAKYA_HOME at a non-existent path so loadChanakyaConfig()
    // hits the catch branch immediately — eliminates I/O latency variance
    // that can cause the microtask-drain count to be insufficient on CI.
    process.env.CHANAKYA_HOME = '/tmp/__chanakya_test_nonexistent__'
  })

  afterEach(() => {
    vi.useRealTimers()
    if (prevTimeout === undefined) delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
    else process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = prevTimeout
    if (prevIdle === undefined) delete process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
    else process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = prevIdle
    if (prevOverrides === undefined) delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
    else process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = prevOverrides
    if (prevHome === undefined) delete process.env.CHANAKYA_HOME
    else process.env.CHANAKYA_HOME = prevHome
  })

  // ─── Field path: override applies ───────────────────────────────────────────

  it('(C1-field) Bash override=300s, default=60s — Bash tool_call without result at 100s → no timeout fires (within override)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    const BASE_TIMEOUT_MS = 60_000   // 60s default
    const BASH_OVERRIDE_S = 300      // 300s override for Bash
    const ADVANCE_MS = 100_000       // 100s — past 60s default, within 300s override

    const { mockAdapter, adapterCancel } = makeStuckAdapter('Bash')
    const captured: SessionEventCapture[] = []

    const dispatchPromise = dispatchOneTask({
      runId: 'r-ov-c1f',
      taskId: 't-ov-c1f',
      name: 'bash-override-field',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      // Field path — no env mutation
      toolCallTimeoutMs: BASE_TIMEOUT_MS,
      toolCallTimeoutOverrides: { Bash: BASH_OVERRIDE_S },
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    // Drain microtasks until tool_call is captured, then verify no spurious timeout.
    await waitFor(() => captured.some(e => e.type === 'tool_call'))
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)

    // Advance 100s — past the 60s base default, but within the 300s Bash override.
    // The timer must NOT fire.
    await vi.advanceTimersByTimeAsync(ADVANCE_MS)
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)
    expect(adapterCancel).not.toHaveBeenCalled()

    // Advance another 201s (total 301s) — now past the 300s override. Timer fires.
    await vi.advanceTimersByTimeAsync(201_000)
    const result = await dispatchPromise

    expect(result.status).toBe('failure')
    expect(result.error).toBe('tool call exceeded timeout')
    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).tool).toBe('Bash')
    // effectiveTimeoutMs should be the override value (300s in ms)
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(300_000)
  })

  // ─── Field path: default applies to unmapped tool ────────────────────────────

  it('(C2-field) WebSearch not in override map, default=60s — WebSearch tool_call without result at 70s → timeout fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    const BASE_TIMEOUT_MS = 60_000

    const { mockAdapter, adapterCancel } = makeStuckAdapter('WebSearch')
    const captured: SessionEventCapture[] = []

    const dispatchPromise = dispatchOneTask({
      runId: 'r-ov-c2f',
      taskId: 't-ov-c2f',
      name: 'websearch-default-field',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      // Field path — Bash override present, WebSearch is NOT mapped
      toolCallTimeoutMs: BASE_TIMEOUT_MS,
      toolCallTimeoutOverrides: { Bash: 300 },
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    await waitFor(() => captured.some(e => e.type === 'tool_call'))
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)

    // Advance past 60s — the default fires because WebSearch has no override.
    await vi.advanceTimersByTimeAsync(BASE_TIMEOUT_MS)
    const result = await dispatchPromise

    expect(adapterCancel).toHaveBeenCalled()
    expect(result.status).toBe('failure')
    expect(result.error).toBe('tool call exceeded timeout')
    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).tool).toBe('WebSearch')
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(BASE_TIMEOUT_MS)
  })

  // ─── Env path: override applies ─────────────────────────────────────────────

  it('(C1-env) Bash override=300s via env — Bash tool_call without result at 100s → no timeout fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    const BASE_TIMEOUT_MS = 60_000

    // Env-var path — no input fields
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(BASE_TIMEOUT_MS)
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = JSON.stringify({ Bash: 300 })

    const { mockAdapter, adapterCancel } = makeStuckAdapter('Bash')
    const captured: SessionEventCapture[] = []

    const dispatchPromise = dispatchOneTask({
      runId: 'r-ov-c1e',
      taskId: 't-ov-c1e',
      name: 'bash-override-env',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      // Deliberately omit toolCallTimeoutMs and toolCallTimeoutOverrides fields
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    await waitFor(() => captured.some(e => e.type === 'tool_call'))

    // 100s — past 60s base, within 300s Bash override
    await vi.advanceTimersByTimeAsync(100_000)
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)
    expect(adapterCancel).not.toHaveBeenCalled()

    // 201s more (total 301s) — past the 300s override
    await vi.advanceTimersByTimeAsync(201_000)
    const result = await dispatchPromise

    expect(result.status).toBe('failure')
    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).tool).toBe('Bash')
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(300_000)
  })

  // ─── Env path: default applies to unmapped tool ──────────────────────────────

  it('(C2-env) WebSearch not in override env — WebSearch tool_call without result at 70s → timeout fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    const BASE_TIMEOUT_MS = 60_000

    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(BASE_TIMEOUT_MS)
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = JSON.stringify({ Bash: 300 })

    const { mockAdapter, adapterCancel } = makeStuckAdapter('WebSearch')
    const captured: SessionEventCapture[] = []

    const dispatchPromise = dispatchOneTask({
      runId: 'r-ov-c2e',
      taskId: 't-ov-c2e',
      name: 'websearch-default-env',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      // Deliberately omit toolCallTimeoutMs and toolCallTimeoutOverrides fields
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    await waitFor(() => captured.some(e => e.type === 'tool_call'))
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)

    // Advance past the 60s default — WebSearch has no override so it fires.
    await vi.advanceTimersByTimeAsync(BASE_TIMEOUT_MS)
    const result = await dispatchPromise

    expect(adapterCancel).toHaveBeenCalled()
    expect(result.status).toBe('failure')
    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).tool).toBe('WebSearch')
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(BASE_TIMEOUT_MS)
  })

  // ─── 3-way precedence: input field wins over conflicting env ─────────────────

  it('(C3-precedence) input.toolCallTimeoutOverrides wins over CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES when both set', async () => {
    // Discriminating values: env says Bash=120s, input says Bash=300s.
    // If input wins, the timer fires at 300s.
    // If env wins, the timer fires at 120s.
    // Assert the timeout event carries timeoutMs=300_000 (input value).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    const BASE_TIMEOUT_MS = 60_000
    const ENV_BASH_OVERRIDE_S = 120   // env path value (lower)
    const INPUT_BASH_OVERRIDE_S = 300 // input field value (higher, must win)

    // Set BOTH env AND input with disagreeing Bash values.
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(BASE_TIMEOUT_MS)
    process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = JSON.stringify({ Bash: ENV_BASH_OVERRIDE_S })

    const { mockAdapter, adapterCancel } = makeStuckAdapter('Bash')
    const captured: SessionEventCapture[] = []

    const dispatchPromise = dispatchOneTask({
      runId: 'r-ov-c3p',
      taskId: 't-ov-c3p',
      name: 'precedence-test',
      intent: 'do',
      agentType: 'codex',
      baseBranch: 'main',
      publishMode: 'none',
      toolCallTimeoutMs: BASE_TIMEOUT_MS,
      // Input override disagrees with env — input MUST win.
      toolCallTimeoutOverrides: { Bash: INPUT_BASH_OVERRIDE_S },
      _adapterFactory: () => mockAdapter as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
      _sandboxFactory: fakeSandbox(),
      _sessionFactory: fakeSessionFactory(captured),
    })

    await waitFor(() => captured.some(e => e.type === 'tool_call'))
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)

    // Advance to 125s — past env's 120s value but within input's 300s value.
    // If env wins, timeout fires here. If input wins, it does NOT.
    await vi.advanceTimersByTimeAsync(125_000)
    expect(captured.some(e => e.type === 'tool_call_timeout')).toBe(false)
    expect(adapterCancel).not.toHaveBeenCalled()

    // Advance another 176s (total 301s) — past input's 300s. Timer fires.
    await vi.advanceTimersByTimeAsync(176_000)
    const result = await dispatchPromise

    expect(result.status).toBe('failure')
    expect(result.error).toBe('tool call exceeded timeout')
    const timeoutEvent = captured.find(e => e.type === 'tool_call_timeout')
    expect(timeoutEvent).toBeDefined()
    expect((timeoutEvent!.payload as any).tool).toBe('Bash')
    // Must be input's 300s (not env's 120s) — this is the discriminating assertion.
    expect((timeoutEvent!.payload as any).timeoutMs).toBe(INPUT_BASH_OVERRIDE_S * 1000)
  })
})
