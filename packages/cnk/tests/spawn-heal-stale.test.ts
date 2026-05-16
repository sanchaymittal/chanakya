/**
 * Spawn heals stale registry — 2026-05-14 incident fix.
 *
 * Scenario: cnkd.json points at a pid that no longer exists, plus a leftover
 * sock file (from prior daemon's failed cleanup). Without heal, the new
 * daemon's listen() can hit EADDRINUSE on the stale sock and spawn never
 * becomes ready → 'cnk daemon failed to become ready within timeout'.
 *
 * Heal path: ensureDaemonRunning detects `rec && !isAlive(rec.pid)` and
 * unlinks both cnkd.json + sockPath before invoking spawnFn.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let home: string
let prevHome: string | undefined

beforeEach(() => {
  vi.resetModules()
  home = mkdtempSync(path.join(tmpdir(), 'cnk-heal-'))
  prevHome = process.env.CNK_HOME
  process.env.CNK_HOME = home
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.CNK_HOME
  else process.env.CNK_HOME = prevHome
  rmSync(home, { recursive: true, force: true })
})

describe('ensureDaemonRunning — heals stale registry', () => {
  it('unlinks cnkd.json + sockPath when cnkd.json points at a dead pid', async () => {
    const { writeCnkdJson } = await import('../src/daemon/cnkd-json.js')
    const { registryPath: jsonPath, sockPath } = await import('../src/runtime/state-paths.js')

    // Seed stale state: pid that won't exist (>1M, well above realistic),
    // plus a touch-file at sockPath to simulate the leftover unix socket.
    writeCnkdJson({ pid: 9_999_999, version: '0.0.1', sockPath: sockPath() })
    writeFileSync(sockPath(), '')  // touch — simulates leftover sock inode

    expect(existsSync(jsonPath())).toBe(true)
    expect(existsSync(sockPath())).toBe(true)

    const { ensureDaemonRunning } = await import('../src/runtime/daemon.js')
    let spawnFnCalled = false
    let registryGoneAtSpawnTime = false
    let sockGoneAtSpawnTime = false

    await ensureDaemonRunning({
      expectedVersion: '0.0.1',
      isAlive: () => false,  // pid is dead
      isSocketConnectable: async () => false,  // sock unconnectable
      spawnFn: async () => {
        spawnFnCalled = true
        // At spawn time, the heal should have already run: registry + sock unlinked.
        registryGoneAtSpawnTime = !existsSync(jsonPath())
        sockGoneAtSpawnTime = !existsSync(sockPath())
      },
    })

    expect(spawnFnCalled).toBe(true)
    expect(registryGoneAtSpawnTime).toBe(true)
    expect(sockGoneAtSpawnTime).toBe(true)
  })

  it('does NOT touch state when daemon is healthy (live pid + connectable sock)', async () => {
    const { writeCnkdJson } = await import('../src/daemon/cnkd-json.js')
    const { registryPath: jsonPath, sockPath } = await import('../src/runtime/state-paths.js')

    writeCnkdJson({ pid: process.pid, version: '0.0.1', sockPath: sockPath() })
    writeFileSync(sockPath(), '')

    const { ensureDaemonRunning } = await import('../src/runtime/daemon.js')
    let spawnFnCalled = false

    await ensureDaemonRunning({
      expectedVersion: '0.0.1',
      isAlive: () => true,  // pid live
      isSocketConnectable: async () => true,  // sock connectable
      spawnFn: async () => { spawnFnCalled = true },
    })

    expect(spawnFnCalled).toBe(false)
    expect(existsSync(jsonPath())).toBe(true)  // untouched
    expect(existsSync(sockPath())).toBe(true)  // untouched
  })
})
