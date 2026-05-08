/**
 * C3 — cnk dispatch CLI must support permissionMode/sandboxMode/notify/
 * parentContext flags so shell/cron/CI parity matches the MCP path.
 */
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/rpc/server.js'
import { runDispatchCli } from '../src/cli/dispatch.js'

function setupHome(): { home: string; sock: string; restore: () => void } {
  const home = path.join(tmpdir(), `cnk-c3-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  fs.mkdirSync(home, { recursive: true })
  const prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  const sock = path.join(home, 'cnkd.sock')
  fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({ pid: process.pid, version: 'test', sockPath: sock, startedAt: 0 }))
  return { home, sock, restore: () => { if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME; fs.rmSync(home, { recursive: true, force: true }) } }
}

describe('cnk dispatch CLI fields', () => {
  it('forwards permissionMode + sandboxMode flags', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--permission-mode', 'plan', '--sandbox-mode', 'read-only'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.permissionMode).toBe('plan')
    expect(captured.sandboxMode).toBe('read-only')
    await stop()
    restore()
  })

  it('forwards --notify-file as NotifyTarget[]', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/notify.json'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.notify).toEqual([{ kind: 'file', target: '/tmp/notify.json' }])
    await stop()
    restore()
  })

  it('forwards --parent-context-json parsed', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--parent-context-json', '{"harness":"cc","sessionId":"s1"}'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.parentContext).toEqual({ harness: 'cc', sessionId: 's1' })
    await stop()
    restore()
  })

  it('--input-json escape hatch overrides individual flags', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const payload = { intent: 'full', agent: 'mock', permissionMode: 'acceptEdits', notify: [{ kind: 'exec', target: '/bin/echo' }] }
    const code = await runDispatchCli(
      ['--input-json', JSON.stringify(payload)],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured).toMatchObject(payload)
    await stop()
    restore()
  })
})
