import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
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
  it('passes private worker payload through a 0o600 file instead of argv', async () => {
    const secretIntent = 'private prompt should not appear in argv'
    const unref = vi.fn()
    const spawnSubagent = vi.fn(() => ({ pid: 1234, kill: vi.fn(), unref }))
    vi.doMock('@sanchaymittal/cnk-storage', () => ({
      appendEvent: vi.fn().mockReturnValue({}),
      registerAborter: vi.fn(),
      deregisterAborter: vi.fn(),
    }))
    vi.doMock('@sanchaymittal/cnk-event', () => ({
      buildTerminalEnvelope: vi.fn(() => ({ specversion: '1.0', data: {} })),
      createTransientSubs: vi.fn().mockResolvedValue(undefined),
      emit: vi.fn().mockResolvedValue(undefined),
      getPidStore: vi.fn(() => ({
        record: vi.fn().mockResolvedValue(undefined),
      })),
      getSeqStore: vi.fn(() => ({ nextSubjectSeq: vi.fn().mockResolvedValue(2) })),
    }))
    vi.doMock('../src/daemon/spawn-subagent.js', () => ({
      spawnSubagent,
    }))

    const { dispatchOutOfProcess } = await import('../src/execution/dispatch.js')
    await dispatchOutOfProcess({
      intent: secretIntent,
      agent: 'mock',
      notify: [{ kind: 'file', path: '/tmp/x.ndjson' }],
    })

    const args = spawnSubagent.mock.calls[0]![1] as string[]
    expect(JSON.stringify(args)).not.toContain(secretIntent)
    expect(args).toContain('--json-file')
    const payloadPath = args[args.indexOf('--json-file') + 1]!
    expect(statSync(payloadPath).mode & 0o777).toBe(0o600)
    const payload = JSON.parse(readFileSync(payloadPath, 'utf8')) as {
      intent?: string
      _startGatePath?: string
    }
    expect(payload.intent).toBe(secretIntent)
    expect(payload._startGatePath).toMatch(/worker-gates\/.+\.ready$/)
    expect(unref).toHaveBeenCalledTimes(1)
  })

  it('writes a terminal error if transient subscription setup fails', async () => {
    vi.doMock('@sanchaymittal/cnk-storage', () => ({
      appendEvent: vi.fn().mockReturnValue({}),
      registerAborter: vi.fn(),
      deregisterAborter: vi.fn(),
    }))
    const emit = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@sanchaymittal/cnk-event', () => ({
      buildTerminalEnvelope: vi.fn(() => ({ specversion: '1.0', data: {} })),
      createTransientSubs: vi.fn().mockRejectedValue(new Error('notify setup failed')),
      emit,
      getPidStore: vi.fn(),
      getSeqStore: vi.fn(() => ({ nextSubjectSeq: vi.fn().mockResolvedValue(2) })),
    }))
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
    vi.doMock('@sanchaymittal/cnk-storage', () => ({
      appendEvent: vi.fn().mockReturnValue({}),
      registerAborter: vi.fn(),
      deregisterAborter: vi.fn(),
    }))
    const emit = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@sanchaymittal/cnk-event', () => ({
      buildTerminalEnvelope: vi.fn(() => ({ specversion: '1.0', data: {} })),
      createTransientSubs: vi.fn().mockResolvedValue(undefined),
      emit,
      getPidStore: vi.fn(() => ({
        record: vi.fn().mockRejectedValue(new Error('pid store write failed')),
      })),
      getSeqStore: vi.fn(() => ({ nextSubjectSeq: vi.fn().mockResolvedValue(2) })),
    }))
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
    const args = spawnSubagent.mock.calls[0]![1] as string[]
    const payloadPath = args[args.indexOf('--json-file') + 1]!
    expect(existsSync(payloadPath)).toBe(false)
  })
})
