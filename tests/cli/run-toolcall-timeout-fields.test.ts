/**
 * Verifies that --tool-call-timeout / --tool-call-timeout-overrides flags on
 * `chanakya run` are threaded to dispatchOneTask as fields on
 * DispatchOneTaskInput (no process.env mutation by the CLI).
 *
 * Closes #356: thread toolCallTimeoutMs + toolCallTimeoutOverrides through the
 * full chain `run` → orchestrator → run-coordinator → dispatchOneTask. The
 * env-fallback read path inside dispatch-one-task is preserved (validated by
 * the existing tests in tests/unit/tool-call-timeout-overrides.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock dispatchOneTask so we can intercept the input it receives. The orchestrator
// calls run-coordinator which calls dispatchOneTask — mocking the leaf is enough
// to assert the field reaches the bottom of the chain.
vi.mock('../../src/core/dispatch-one-task', () => ({
  dispatchOneTask: vi.fn(),
}))

// Avoid the real ObserverServer (would bind a port). The orchestrator → coordinator
// path constructs one inside execute() — stub it out.
vi.mock('../../src/runtime/observer-server', () => ({
  ObserverServer: class {
    async start(): Promise<void> {}
    async stop(): Promise<void> {}
  },
}))

// Stub Sandbox factory — dispatchOneTask is mocked so this isn't strictly needed,
// but defending against any incidental construction during graph wiring.
vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/tmp/fake-sb',
      branch: 'feat/x',
      diffSinceBase: vi.fn().mockResolvedValue(''),
      commitAll: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('http://pr-url'),
      currentBranch: vi.fn().mockReturnValue('feat/x'),
    }),
  },
}))

import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { runCommand } from '../../src/cli/commands/run'
import { closeDb } from '../../src/memory/sqlite'

const mockDispatch = vi.mocked(dispatchOneTask)

const SUCCESS_RESULT = {
  taskId: 't',
  status: 'success' as const,
  diff: '',
  summary: 'ok',
  artifacts: [],
}

let prevTimeoutEnv: string | undefined
let prevOverridesEnv: string | undefined
let consoleSpy: ReturnType<typeof vi.spyOn>
let consoleErrSpy: ReturnType<typeof vi.spyOn>
let origIsTTY: boolean | undefined

beforeEach(() => {
  process.env.CHANAKYA_DB_PATH = ':memory:'
  prevTimeoutEnv = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
  prevOverridesEnv = process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
  delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
  delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
  vi.clearAllMocks()
  mockDispatch.mockResolvedValue(SUCCESS_RESULT)
  consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  origIsTTY = (process.stdout as { isTTY?: boolean }).isTTY
  // Disable TTY so the file-tail watcher doesn't start (it doesn't affect dispatch
  // input but it's irrelevant noise for this test).
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
  process.exitCode = undefined
})

afterEach(() => {
  closeDb()
  delete process.env.CHANAKYA_DB_PATH
  if (prevTimeoutEnv === undefined) delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS
  else process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = prevTimeoutEnv
  if (prevOverridesEnv === undefined) delete process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES
  else process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = prevOverridesEnv
  Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
  consoleSpy.mockRestore()
  consoleErrSpy.mockRestore()
})

describe('chanakya run — toolCallTimeoutMs field threading (#356)', () => {
  it('toolCallTimeoutMs option threads through to dispatchOneTask as field', async () => {
    // 300_000 ms == --tool-call-timeout 300 (CLI converts seconds → ms before
    // calling runCommand).
    await runCommand('test intent', {
      publishMode: 'none',
      toolCallTimeoutMs: 300_000,
    })

    expect(mockDispatch).toHaveBeenCalledOnce()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.toolCallTimeoutMs).toBe(300_000)
  })

  it('toolCallTimeoutOverrides option threads through to dispatchOneTask as field', async () => {
    // The override map is in seconds (the dispatch-one-task contract; see
    // tests/unit/tool-call-timeout-overrides.test.ts line 181-182).
    // CLI parses --tool-call-timeout-overrides JSON without converting units.
    await runCommand('test intent', {
      publishMode: 'none',
      toolCallTimeoutOverrides: { Bash: 300 },
    })

    expect(mockDispatch).toHaveBeenCalledOnce()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.toolCallTimeoutOverrides).toEqual({ Bash: 300 })
  })

  it('both fields can be threaded together', async () => {
    await runCommand('test intent', {
      publishMode: 'none',
      toolCallTimeoutMs: 300_000,
      toolCallTimeoutOverrides: { Bash: 300, WebSearch: 120 },
    })

    expect(mockDispatch).toHaveBeenCalledOnce()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.toolCallTimeoutMs).toBe(300_000)
    expect(call.toolCallTimeoutOverrides).toEqual({ Bash: 300, WebSearch: 120 })
  })

  it('omitted options leave dispatch fields undefined (env fallback path preserved)', async () => {
    // No timeout opts on runCommand → dispatch receives undefined for both fields,
    // which lets dispatch-one-task fall through to its env-var fallback path.
    await runCommand('test intent', { publishMode: 'none' })

    expect(mockDispatch).toHaveBeenCalledOnce()
    const call = mockDispatch.mock.calls[0][0]
    expect(call.toolCallTimeoutMs).toBeUndefined()
    expect(call.toolCallTimeoutOverrides).toBeUndefined()
  })

  it('runCommand does NOT mutate process.env.CHANAKYA_TOOL_CALL_TIMEOUT_* when called with fields', async () => {
    // No mutation invariant — verifies the migration from env-mutation to field
    // threading. Snapshot the env before/after the call: it must be unchanged.
    expect(process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS).toBeUndefined()
    expect(process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES).toBeUndefined()

    await runCommand('test intent', {
      publishMode: 'none',
      toolCallTimeoutMs: 300_000,
      toolCallTimeoutOverrides: { Bash: 300 },
    })

    expect(process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS).toBeUndefined()
    expect(process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES).toBeUndefined()
  })
})
