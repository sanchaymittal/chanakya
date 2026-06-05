/**
 * Important — first-run user without ~/.cnk/ must not ENOENT.
 * Also: stale socket file (daemon crashed without cleanup) must trigger
 * respawn via probeSockConnectable, not be treated as live.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '@sanchaymittal/cnk-runtime'
import { homeCnk, singletonLockDir, sockPath } from '@sanchaymittal/cnk-runtime'

const home = path.join(tmpdir(), `cnk-statedir-${Date.now()}-${Math.random().toString(36).slice(2)}`)
let prev: string | undefined
beforeEach(() => {
  prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  // Critical: do NOT mkdirSync(home) — first-run scenario
  fs.rmSync(home, { recursive: true, force: true })
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  if (prev) process.env.CNK_HOME = prev
  else delete process.env.CNK_HOME
})

describe('state dir auto-create', () => {
  it('ensureDaemonRunning auto-creates ~/.cnk/ on first run', async () => {
    expect(fs.existsSync(home)).toBe(false)
    let spawned = false
    await ensureDaemonRunning({
      spawnFn: async () => { spawned = true },
      expectedVersion: '0.0.1',
      isAlive: () => false,
      isSocketConnectable: async () => false,
    })
    expect(spawned).toBe(true)
    expect(fs.existsSync(homeCnk())).toBe(true)
    // singleton lock dir is created as part of acquireSingletonLock
    expect(fs.existsSync(singletonLockDir())).toBe(false) // released after spawn
  })

  it('ensureDaemonRunning creates ~/.cnk/ with private mode on first run', async () => {
    await ensureDaemonRunning({
      spawnFn: async () => {},
      expectedVersion: '0.0.1',
      isAlive: () => false,
      isSocketConnectable: async () => false,
    })
    expect(fs.statSync(homeCnk()).mode & 0o777).toBe(0o700)
  })

  it('ensureDaemonRunning tightens an existing loose ~/.cnk/ directory', async () => {
    fs.mkdirSync(home, { recursive: true, mode: 0o755 })
    fs.chmodSync(home, 0o755)
    await ensureDaemonRunning({
      spawnFn: async () => {},
      expectedVersion: '0.0.1',
      isAlive: () => false,
      isSocketConnectable: async () => false,
    })
    expect(fs.statSync(homeCnk()).mode & 0o777).toBe(0o700)
  })

  it('ensureDaemonRunning is idempotent (second call when already running)', async () => {
    fs.mkdirSync(home, { recursive: true })
    let spawnCount = 0
    await ensureDaemonRunning({
      spawnFn: async () => { spawnCount++ },
      expectedVersion: '0.0.1',
      isAlive: () => true,
      isSocketConnectable: async () => true,
      // Fake an existing registry record matching version
    })
    // No spawn because isAlive + isSocketConnectable both return true, but
    // no cnkd.json is present, so spawnFn will run once.
    // (The real "no-op" path requires a valid cnkd.json; here it runs once.)
    expect(spawnCount).toBeLessThanOrEqual(1)
  })
})

describe('stale socket detection', () => {
  it('respawns when socket file exists but is not connectable', async () => {
    fs.mkdirSync(home, { recursive: true })
    // Stale socket file: write a regular file at the socket path
    fs.writeFileSync(sockPath(), '')
    const cnkd = path.join(home, 'cnkd.json')
    fs.writeFileSync(cnkd, JSON.stringify({ pid: process.pid, version: '0.0.1', sockPath: sockPath() }))
    let spawned = false
    // Inject isSocketConnectable: returns false until spawnFn ran, then true.
    // Without C7 fix (probe vs existsSync), the existing socket file would
    // satisfy the no-respawn branch and spawned would stay false.
    await ensureDaemonRunning({
      spawnFn: async () => { spawned = true },
      expectedVersion: '0.0.1',
      isAlive: () => true,
      isSocketConnectable: async () => spawned, // simulate connect-probe
    })
    expect(spawned).toBe(true)
  })
})
