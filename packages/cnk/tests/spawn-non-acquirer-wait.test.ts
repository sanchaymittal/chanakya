/**
 * Spawn non-acquirer waits for existing daemon ready — PR #425 P1 fix.
 *
 * Scenario: a sibling cnkcli process (process A) holds the singleton lock
 * and is in the middle of spawning the daemon. Current process (B) calls
 * ensureDaemonRunning(). Pre-fix: !acquired → immediate return → caller's
 * next step (UDS connect) raced ahead and failed. Fix: non-acquirer polls
 * cnkd.json + sock readiness with bounded timeout (matches owning branch).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let home: string
let prevHome: string | undefined

beforeEach(() => {
  vi.resetModules()
  home = mkdtempSync(path.join(tmpdir(), 'cnk-spawn-wait-'))
  prevHome = process.env.CNK_HOME
  process.env.CNK_HOME = home
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.CNK_HOME
  else process.env.CNK_HOME = prevHome
  rmSync(home, { recursive: true, force: true })
})

describe('ensureDaemonRunning — non-acquirer waits for existing daemon', () => {
  it('waits for cnkd.json + sock to appear when another process owns the lock', async () => {
    const { acquireSingletonLock, releaseSingletonLock } = await import('../src/daemon/singleton-lock.js')
    const { singletonLockDir, sockPath } = await import('../src/runtime/state-paths.js')
    const { writeCnkdJson } = await import('../src/daemon/cnkd-json.js')

    // Simulate "another process" by acquiring the singleton lock first.
    const acq = await acquireSingletonLock(singletonLockDir())
    expect(acq.acquired).toBe(true)

    try {
      let sockReady = false
      const spawnFn = vi.fn(async () => { /* should NOT be called — we're not the acquirer */ })

      const { ensureDaemonRunning } = await import('../src/runtime/daemon.js')

      // Kick off the call — should NOT acquire the lock, must wait for ready.
      const call = ensureDaemonRunning({
        expectedVersion: '0.0.1',
        isAlive: () => true,
        isSocketConnectable: async () => sockReady,
        spawnFn,
        readyTimeoutMs: 5_000,
      })

      // Simulate the owning process completing spawn after ~100ms.
      setTimeout(() => {
        writeCnkdJson({ pid: process.pid, version: '0.0.1', sockPath: sockPath() })
        sockReady = true
      }, 100)

      await call
      // Non-acquirer must NOT have called spawnFn.
      expect(spawnFn).not.toHaveBeenCalled()
    } finally {
      await releaseSingletonLock(singletonLockDir())
    }
  })

  it('throws timeout error when daemon never becomes ready', async () => {
    const { acquireSingletonLock, releaseSingletonLock } = await import('../src/daemon/singleton-lock.js')
    const { singletonLockDir } = await import('../src/runtime/state-paths.js')

    const acq = await acquireSingletonLock(singletonLockDir())
    expect(acq.acquired).toBe(true)

    try {
      const spawnFn = vi.fn(async () => { /* won't be called */ })
      const { ensureDaemonRunning } = await import('../src/runtime/daemon.js')

      // No cnkd.json ever written, sock never connectable → must timeout.
      await expect(
        ensureDaemonRunning({
          expectedVersion: '0.0.1',
          isAlive: () => false,
          isSocketConnectable: async () => false,
          spawnFn,
          readyTimeoutMs: 200, // short timeout for test speed
        })
      ).rejects.toThrow(/owned by another process.*failed to become ready/)
      expect(spawnFn).not.toHaveBeenCalled()
    } finally {
      await releaseSingletonLock(singletonLockDir())
    }
  })
})
