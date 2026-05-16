import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/transport/uds-server.js'
import { runRotateCli } from '../src/cli/rotate.js'

function setupHome(): { home: string; sock: string; restore: () => void } {
  const home = path.join(tmpdir(), `cnk-rotate-${Date.now()}-${Math.random().toString(36).slice(2)}`)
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

describe('cnk rotate CLI', () => {
  it('exits 1 with usage message when no --subId provided', async () => {
    const stderrLines: string[] = []
    const orig = process.stderr.write.bind(process.stderr)
    process.stderr.write = (s: string | Uint8Array, ...rest: unknown[]) => {
      stderrLines.push(typeof s === 'string' ? s : String(s))
      return orig(s, ...(rest as []))
    }
    try {
      const code = await runRotateCli([], { expectedVersion: 'test', spawnFn: async () => {} })
      expect(code).toBe(1)
      expect(stderrLines.join('')).toMatch(/usage: cnk rotate --subId <subId>/)
    } finally {
      process.stderr.write = orig
    }
  })

  it('calls rotate_signing_key handler with {subId} when --subId provided', async () => {
    const { sock, restore } = setupHome()
    let captured: unknown
    const stop = await startRpcServer(sock, {
      rotate_signing_key: async (p) => { captured = p; return { newSigningKey: 'key123', oldKeyValidUntil: '2026-06-01T00:00:00.000Z' } },
    })
    const captured_out: string[] = []
    try {
      const code = await runRotateCli(
        ['--subId', 'sub_X'],
        { expectedVersion: 'test', writeOut: (s) => captured_out.push(s), spawnFn: async () => {} },
      )
      expect(code).toBe(0)
      expect(captured).toEqual({ subId: 'sub_X' })
      expect(captured_out.join('')).toContain('newSigningKey')
    } finally {
      await stop()
      restore()
    }
  })
})
