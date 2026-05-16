import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/transport/uds-server.js'
import { runDispatchCli } from '../src/cli/dispatch.js'

describe('cnk dispatch CLI', () => {
  it('calls daemon dispatch and prints subagentId', async () => {
    const home = path.join(tmpdir(), `cnk-cli-${Date.now()}`)
    fs.mkdirSync(home, { recursive: true })
    const prev = process.env.CNK_HOME; process.env.CNK_HOME = home
    const sock = path.join(home, 'cnkd.sock')
    fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({ pid: process.pid, version: 'test', sockPath: sock, startedAt: 0 }))
    const stop = await startRpcServer(sock, { dispatch: async (_p) => ({ subagentId: 'X', terminalReached: false }) })
    const captured: string[] = []
    const code = await runDispatchCli(['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/cnk-cli-test.json'], { expectedVersion: 'test', writeOut: (s) => captured.push(s), spawnFn: async () => {} })
    expect(code).toBe(0)
    expect(captured.join('')).toContain('X')
    await stop()
    fs.rmSync(home, { recursive: true, force: true })
    if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
  })
})
