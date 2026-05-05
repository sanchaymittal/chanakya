import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/memory/sqlite', async () => {
  const actual = await vi.importActual<typeof import('../../src/memory/sqlite')>('../../src/memory/sqlite')
  return {
    ...actual,
    createRun: vi.fn(),
    createThread: vi.fn(),
    insertDagTask: vi.fn(),
    appendEvent: vi.fn(),
    getRunThreads: vi.fn(() => []),
  }
})

vi.mock('../../src/runtime/observer-server', () => ({
  ObserverServer: class {
    async start(): Promise<void> { /* no-op */ }
    async close(): Promise<void> { /* no-op */ }
  },
}))

import { RunCoordinator, WATCHDOG_TIMEOUT_MS_DEFAULT } from '../../src/coordinator/run-coordinator'

describe('zombie watchdog — wall-clock timeout in coordinator', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exports WATCHDOG_TIMEOUT_MS_DEFAULT (30 min) as the hard cap', () => {
    expect(WATCHDOG_TIMEOUT_MS_DEFAULT).toBe(30 * 60 * 1000)
  })

  it('resolves with finalStatus=failure when bus never emits run:finished/run:failed within watchdog window', async () => {
    const coord = new RunCoordinator()
    ;(coord as unknown as { _watchdogTimeoutMs: number })._watchdogTimeoutMs = 50

    vi.spyOn(coord as unknown as { _spawnTask: (...args: unknown[]) => Promise<void> }, '_spawnTask').mockResolvedValue(undefined)
    vi.spyOn(coord as unknown as { _subscribeToBus: () => void }, '_subscribeToBus').mockImplementation(() => undefined)

    const t0 = Date.now()
    const result = await coord.execute({ intent: 'test', baseBranch: 'main', agent: 'auto' })
    const elapsed = Date.now() - t0

    expect(result.finalStatus).toBe('failure')
    expect(elapsed).toBeGreaterThanOrEqual(40)
    expect(elapsed).toBeLessThan(2000)
  })
})

describe('zombie watchdog — PPID=1 orphan exit in runCommand', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { void code; return undefined as never }) as never)
  })

  afterEach(() => {
    exitSpy.mockRestore()
  })

  it('exports a watcher factory that calls process.exit(2) when ppid is 1', async () => {
    const { _ppidWatcherTick } = await import('../../src/cli/commands/run')
    // Simulate orphaned: ppid getter returns 1
    const origPpid = process.ppid
    Object.defineProperty(process, 'ppid', { get: () => 1, configurable: true })

    _ppidWatcherTick()

    expect(exitSpy).toHaveBeenCalledWith(2)

    Object.defineProperty(process, 'ppid', { get: () => origPpid, configurable: true })
  })

  it('does NOT call process.exit when ppid is non-1', async () => {
    const { _ppidWatcherTick } = await import('../../src/cli/commands/run')
    const origPpid = process.ppid
    Object.defineProperty(process, 'ppid', { get: () => 12345, configurable: true })

    _ppidWatcherTick()

    expect(exitSpy).not.toHaveBeenCalled()

    Object.defineProperty(process, 'ppid', { get: () => origPpid, configurable: true })
  })
})
