import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/transport/uds-server.js'
import { runSubCli } from '../src/cli/sub.js'

function setupHome(): { home: string; sock: string; restore: () => void } {
  const home = path.join(tmpdir(), `cnk-sub-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  fs.mkdirSync(home, { recursive: true })
  const prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  const sock = path.join(home, 'cnkd.sock')
  fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({ pid: process.pid, version: 'test', sockPath: sock, startedAt: 0 }))
  return {
    home,
    sock,
    restore: () => {
      if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
      fs.rmSync(home, { recursive: true, force: true })
    },
  }
}

describe('cnk sub CLI — T1-2: delete/ping use --subId', () => {
  it('delete --subId sub_X calls unsubscribe with {subId:"sub_X"}', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      unsubscribe: async (p) => { captured = p; return { ok: true } },
    })
    try {
      const code = await runSubCli(
        ['delete', '--subId', 'sub_X'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({ subId: 'sub_X' })
    } finally {
      await stop()
      restore()
    }
  })

  it('delete --id sub_X (legacy) is remapped to {subId:"sub_X"} for backwards compat', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      unsubscribe: async (p) => { captured = p; return { ok: true } },
    })
    try {
      const code = await runSubCli(
        ['delete', '--id', 'sub_X'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({ subId: 'sub_X' })
      expect((captured as Record<string, unknown>).id).toBeUndefined()
    } finally {
      await stop()
      restore()
    }
  })

  it('ping --subId sub_Y calls sub_ping with {subId:"sub_Y"}', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      sub_ping: async (p) => { captured = p; return { ok: true } },
    })
    try {
      const code = await runSubCli(
        ['ping', '--subId', 'sub_Y'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({ subId: 'sub_Y' })
    } finally {
      await stop()
      restore()
    }
  })

  it('ping --id sub_Y (legacy) is remapped to {subId:"sub_Y"}', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      sub_ping: async (p) => { captured = p; return { ok: true } },
    })
    try {
      const code = await runSubCli(
        ['ping', '--id', 'sub_Y'],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({ subId: 'sub_Y' })
      expect((captured as Record<string, unknown>).id).toBeUndefined()
    } finally {
      await stop()
      restore()
    }
  })
})

describe('cnk sub CLI — T1-3: create assembles nested target', () => {
  it('create --kind file builds {target:{kind:"file",path}} for subscribe', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      subscribe: async (p) => { captured = p; return { subId: 'sub_NEW', signingKey: 'key', createdAt: '2026-01-01T00:00:00Z' } },
    })
    try {
      const code = await runSubCli(
        ['create', '--kind', 'file', '--path', '/tmp/out.jsonl', '--filter', "type = 'dev.cnk.subagent.terminal.v1'"],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({
        filter: "type = 'dev.cnk.subagent.terminal.v1'",
        target: { kind: 'file', path: '/tmp/out.jsonl' },
      })
      // flat fields must not be top-level
      expect((captured as Record<string, unknown>).kind).toBeUndefined()
      expect((captured as Record<string, unknown>).path).toBeUndefined()
    } finally {
      await stop()
      restore()
    }
  })

  it('create --kind exec builds {target:{kind:"exec",cmd,args}} for subscribe', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      subscribe: async (p) => { captured = p; return { subId: 'sub_EXEC', signingKey: 'key', createdAt: '2026-01-01T00:00:00Z' } },
    })
    try {
      const code = await runSubCli(
        ['create', '--kind', 'exec', '--cmd', '/bin/sh', '--args', '["-c","cat >> /tmp/x.json"]', '--filter', "type = 'dev.cnk.subagent.terminal.v1'"],
        { expectedVersion: 'test', writeOut: () => {}, spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toMatchObject({
        filter: "type = 'dev.cnk.subagent.terminal.v1'",
        target: { kind: 'exec', cmd: '/bin/sh', args: ['-c', 'cat >> /tmp/x.json'] },
      })
    } finally {
      await stop()
      restore()
    }
  })

  it('create without --filter exits 1', async () => {
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runSubCli(
        ['create', '--kind', 'file', '--path', '/tmp/x'],
        { expectedVersion: 'test', spawnFn: async () => {} },
      )
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/filter/)
    } finally {
      process.stderr.write = orig
    }
  })

  it('create --kind exec with invalid --args JSON exits 1', async () => {
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runSubCli(
        ['create', '--kind', 'exec', '--cmd', '/bin/sh', '--args', 'NOT_JSON', '--filter', "type = 'x'"],
        { expectedVersion: 'test', spawnFn: async () => {} },
      )
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/invalid --args/)
    } finally {
      process.stderr.write = orig
    }
  })
})
