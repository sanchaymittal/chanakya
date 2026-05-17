// cnk/tests/version-skew.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '../src/runtime/daemon.js'
import { writeCnkdJson } from '../src/daemon/cnkd-json.js'

const home = path.join(tmpdir(), `cnk-skew-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('version skew', () => {
  it('SIGTERMs old daemon and respawns when version mismatches', async () => {
    writeCnkdJson({ pid: 99999999, version: 'old', sockPath: 's' })
    const sigtermed: number[] = []
    let respawned = false
    await ensureDaemonRunning({
      spawnFn: async () => { respawned = true },
      expectedVersion: 'new',
      isAlive: (p) => { if (p === 99999999) { sigtermed.push(p); return false } return false },
      isSocketConnectable: async () => false,
    })
    expect(respawned).toBe(true)
    expect(sigtermed).toContain(99999999)
  })

  it('waits for old daemon to exit (isAlive=true→false) before respawn', async () => {
    writeCnkdJson({ pid: 12345678, version: 'old', sockPath: 's' })
    let respawned = false
    const fakeStart = Date.now()
    let aliveCalls = 0
    await ensureDaemonRunning({
      spawnFn: async () => { respawned = true },
      expectedVersion: 'new',
      // Old daemon "exits" after 200ms — exercises the 30s wait loop.
      isAlive: () => { aliveCalls++; return Date.now() - fakeStart < 200 },
      isSocketConnectable: async () => false,
    })
    const elapsed = Date.now() - fakeStart
    expect(respawned).toBe(true)
    // Wait loop polls every 50ms; should take >= ~200ms (4 polls of true).
    expect(elapsed).toBeGreaterThanOrEqual(200)
    expect(aliveCalls).toBeGreaterThanOrEqual(4)
  })
})
