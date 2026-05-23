import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensureDaemonRunning: vi.fn(async () => undefined),
  startDaemon: vi.fn(async () => ({
    close: vi.fn(async () => undefined),
    inFlightCount: vi.fn(() => 0),
  })),
  reAttachSubagents: vi.fn(async () => undefined),
}))

vi.mock('@sanchaymittal/cnk-runtime', async () => {
  const actual = await vi.importActual<typeof import('@sanchaymittal/cnk-runtime')>('@sanchaymittal/cnk-runtime')
  return {
    ...actual,
    ensureDaemonRunning: mocks.ensureDaemonRunning,
    sockPath: () => '/tmp/cnkd-test.sock',
  }
})

vi.mock('../src/daemon/index.js', () => ({
  startDaemon: mocks.startDaemon,
}))

vi.mock('../src/daemon/re-attach.js', () => ({
  reAttachSubagents: mocks.reAttachSubagents,
}))

describe('daemon CLI', () => {
  let prevChild: string | undefined

  beforeEach(() => {
    prevChild = process.env.CNK_DAEMON_CHILD
    delete process.env.CNK_DAEMON_CHILD
    mocks.ensureDaemonRunning.mockClear()
    mocks.startDaemon.mockClear()
    mocks.reAttachSubagents.mockClear()
  })

  afterEach(() => {
    if (prevChild === undefined) delete process.env.CNK_DAEMON_CHILD
    else process.env.CNK_DAEMON_CHILD = prevChild
  })

  it('start --detach returns after ensuring a background daemon', async () => {
    const { runDaemonCli } = await import('../src/cli/daemon-cmd.js')

    const code = await runDaemonCli(['start', '--detach'])

    expect(code).toBe(0)
    expect(mocks.ensureDaemonRunning).toHaveBeenCalledTimes(1)
    expect(mocks.startDaemon).not.toHaveBeenCalled()
  })
})
