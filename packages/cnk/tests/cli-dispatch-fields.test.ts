/**
 * C3 — cnk dispatch CLI must support permissionMode/sandboxMode/notify/
 * parentContext flags so shell/cron/CI parity matches the MCP path.
 */
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/transport/uds-server.js'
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
  it('exits 1 with required-notify error when neither --notify-exec nor --notify-file passed', async () => {
    const { sock, restore } = setupHome()
    const stop = await startRpcServer(sock, {
      dispatch: async (_p) => ({ subagentId: 'X' }),
    })
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runDispatchCli(
        ['--intent', 'hi', '--agent', 'mock'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/--notify-exec.*or.*--notify-file.*required/i)
    } finally {
      process.stderr.write = orig
      await stop()
      restore()
    }
  })

  it('accepts --notify-file <path>', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/x.json'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.notify).toEqual([{ kind: 'file', path: '/tmp/x.json' }])
    await stop()
    restore()
  })

  it('accepts --notify-exec /usr/bin/true', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--notify-exec', '/usr/bin/true'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.notify).toEqual([{ kind: 'exec', cmd: '/usr/bin/true' }])
    await stop()
    restore()
  })

  it('accepts --notify-exec + --notify-exec-args (JSON array)', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--notify-exec', '/bin/sh', '--notify-exec-args', '["-c","cat >> /tmp/x.json"]'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.notify).toEqual([{ kind: 'exec', cmd: '/bin/sh', args: ['-c', 'cat >> /tmp/x.json'] }])
    await stop()
    restore()
  })

  it('forwards --skills-json as skillManifest', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--skills-json', '[{"name":"diagnose","path":"/tmp/skills/diagnose.md","note":"debug bugs"}]', '--notify-file', '/tmp/x.json'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.skillManifest).toEqual([
      { name: 'diagnose', path: '/tmp/skills/diagnose.md', note: 'debug bugs' },
    ])
    await stop()
    restore()
  })

  it('rejects --notify-exec-args that is not a JSON array of strings', async () => {
    const { sock, restore } = setupHome()
    const stop = await startRpcServer(sock, { dispatch: async () => ({ subagentId: 'X' }) })
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runDispatchCli(
        ['--intent', 'hi', '--agent', 'mock', '--notify-exec', '/bin/sh', '--notify-exec-args', '"-c"'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/JSON array of strings/i)
    } finally {
      process.stderr.write = orig
      await stop()
      restore()
    }
  })

  it('rejects --notify-exec-args without --notify-exec', async () => {
    const { sock, restore } = setupHome()
    const stop = await startRpcServer(sock, { dispatch: async () => ({ subagentId: 'X' }) })
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runDispatchCli(
        ['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/x.json', '--notify-exec-args', '["-c","cat"]'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/--notify-exec-args requires --notify-exec/i)
    } finally {
      process.stderr.write = orig
      await stop()
      restore()
    }
  })

  it('forwards permissionMode + sandboxMode flags', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/x.json', '--permission-mode', 'plan', '--sandbox-mode', 'read-only'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.permissionMode).toBe('plan')
    expect(captured.sandboxMode).toBe('read-only')
    await stop()
    restore()
  })

  it('forwards parent-agent + route-preference flags', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'codex', '--parent-agent', 'codex', '--route-preference', 'native', '--notify-file', '/tmp/x.json'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.parentAgent).toBe('codex')
    expect(captured.routePreference).toBe('native')
    await stop()
    restore()
  })

  it('forwards --effort for dispatch-time model selection', async () => {
    const { sock, restore } = setupHome()
    let captured: any
    const stop = await startRpcServer(sock, {
      dispatch: async (p) => { captured = p; return { subagentId: 'X' } },
    })
    const code = await runDispatchCli(
      ['--intent', 'hi', '--agent', 'gemini', '--effort', 'high', '--notify-file', '/tmp/x.json'],
      { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
    )
    expect(code).toBe(0)
    expect(captured.effort).toBe('high')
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
      ['--intent', 'hi', '--agent', 'mock', '--notify-file', '/tmp/x.json', '--parent-context-json', '{"harness":"cc","sessionId":"s1"}'],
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
    const payload = { intent: 'full', agent: 'mock', permissionMode: 'acceptEdits', notify: [{ kind: 'exec', cmd: '/bin/echo' }] }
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
