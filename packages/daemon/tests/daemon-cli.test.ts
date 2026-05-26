import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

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
  let prevHome: string | undefined
  let home: string

  beforeEach(() => {
    prevChild = process.env.CNK_DAEMON_CHILD
    delete process.env.CNK_DAEMON_CHILD
    prevHome = process.env.CNK_HOME
    home = mkdtempSync(path.join(tmpdir(), 'cnk-daemon-cli-'))
    process.env.CNK_HOME = home
    mocks.ensureDaemonRunning.mockClear()
    mocks.startDaemon.mockClear()
    mocks.reAttachSubagents.mockClear()
  })

  afterEach(() => {
    if (prevChild === undefined) delete process.env.CNK_DAEMON_CHILD
    else process.env.CNK_DAEMON_CHILD = prevChild
    if (prevHome === undefined) delete process.env.CNK_HOME
    else process.env.CNK_HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  })

  it('start --detach returns after ensuring a background daemon', async () => {
    const { runDaemonCli } = await import('../src/cli/daemon-cmd.js')

    const code = await runDaemonCli(['start', '--detach'])

    expect(code).toBe(0)
    expect(mocks.ensureDaemonRunning).toHaveBeenCalledTimes(1)
    expect(mocks.startDaemon).not.toHaveBeenCalled()
  })

  it('status reports not running when cnkd.json points at a dead pid', async () => {
    fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({
      pid: 9_999_999,
      version: '0.0.0',
      sockPath: path.join(home, 'cnkd.sock'),
      startedAt: 0,
    }))
    const writes: string[] = []
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk))
      return true
    })
    try {
      const { runDaemonCli } = await import('../src/cli/daemon-cmd.js')

      const code = await runDaemonCli(['status'])

      expect(code).toBe(1)
      expect(writes.join('')).toBe('not running\n')
      expect(fs.existsSync(path.join(home, 'cnkd.json'))).toBe(false)
    } finally {
      out.mockRestore()
    }
  })

  it('status reports starting without deleting cnkd.json while daemon pid is alive but socket is not ready', async () => {
    fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({
      pid: process.pid,
      version: '0.0.0',
      sockPath: path.join(home, 'cnkd.sock'),
      startedAt: 0,
    }))
    const writes: string[] = []
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      writes.push(String(chunk))
      return true
    })
    try {
      const { runDaemonCli } = await import('../src/cli/daemon-cmd.js')

      const code = await runDaemonCli(['status'])

      expect(code).toBe(1)
      expect(writes.join('')).toBe('starting\n')
      expect(fs.existsSync(path.join(home, 'cnkd.json'))).toBe(true)
    } finally {
      out.mockRestore()
    }
  })
})
