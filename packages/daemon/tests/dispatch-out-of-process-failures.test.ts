import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let tmpHome: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-disp-oop-'))
  process.env.CNK_HOME = tmpHome
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('dispatchOutOfProcess setup failures', () => {
  it('writes a terminal error if transient subscription setup fails', async () => {
    vi.doMock('../src/subagent-store.js', () => ({
      appendEvent: vi.fn().mockReturnValue({}),
      registerAborter: vi.fn(),
      deregisterAborter: vi.fn(),
    }))
    vi.doMock('../src/event-protocol/transient-subs.js', () => ({
      createTransientSubs: vi.fn().mockRejectedValue(new Error('notify setup failed')),
    }))
    vi.doMock('../src/event-protocol/registry.js', () => ({
      getPidStore: vi.fn(),
      getSeqStore: vi.fn(() => ({ nextSubjectSeq: vi.fn().mockResolvedValue(2) })),
    }))
    const emit = vi.fn().mockResolvedValue(undefined)
    vi.doMock('../src/event-protocol/broker.js', () => ({ emit }))
    const spawnSubagent = vi.fn()
    vi.doMock('../src/daemon/spawn-subagent.js', () => ({ spawnSubagent }))

    const { dispatchOutOfProcess } = await import('../src/execution/dispatch.js')
    await expect(
      dispatchOutOfProcess({
        intent: 'x',
        agent: 'mock',
        notify: [{ kind: 'file', path: '/tmp/x.ndjson' }],
      }),
    ).rejects.toThrow(/notify setup failed/)

    expect(spawnSubagent).not.toHaveBeenCalled()
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('kills the spawned child if pid persistence fails', async () => {
    const kill = vi.fn(() => true)
    const unref = vi.fn()
    const spawnSubagent = vi.fn(() => ({ pid: 1234, kill, unref }))
    vi.doMock('../src/subagent-store.js', () => ({
      appendEvent: vi.fn().mockReturnValue({}),
      registerAborter: vi.fn(),
      deregisterAborter: vi.fn(),
    }))
    vi.doMock('../src/event-protocol/transient-subs.js', () => ({
      createTransientSubs: vi.fn().mockResolvedValue(undefined),
    }))
    vi.doMock('../src/event-protocol/registry.js', () => ({
      getPidStore: vi.fn(() => ({
        record: vi.fn().mockRejectedValue(new Error('pid store write failed')),
      })),
      getSeqStore: vi.fn(() => ({ nextSubjectSeq: vi.fn().mockResolvedValue(2) })),
    }))
    const emit = vi.fn().mockResolvedValue(undefined)
    vi.doMock('../src/event-protocol/broker.js', () => ({ emit }))
    vi.doMock('../src/daemon/spawn-subagent.js', () => ({
      spawnSubagent,
    }))

    const { dispatchOutOfProcess } = await import('../src/execution/dispatch.js')
    await expect(
      dispatchOutOfProcess({
        intent: 'x',
        agent: 'mock',
        notify: [{ kind: 'file', path: '/tmp/x.ndjson' }],
      }),
    ).rejects.toThrow(/pid store write failed/)

    expect(kill).toHaveBeenCalledWith('SIGTERM')
    expect(unref).not.toHaveBeenCalled()
    expect(emit).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(spawnSubagent.mock.calls[0]![1][3]!) as { _startGatePath?: string }
    expect(payload._startGatePath).toMatch(/worker-gates\/.+\.ready$/)
    expect(existsSync(payload._startGatePath!)).toBe(false)
  })
})
