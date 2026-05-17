import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { drainAndExit, gracefulShutdown, _resetGracefulShutdownForTests } from '../src/daemon/graceful-shutdown.js'
import { bootStores, closeStores, _resetStoresForTests } from '../../event/src/event-protocol/registry.js'
import { acquireSingletonLock } from '../src/daemon/singleton-lock.js'
import { singletonLockDir, sockPath, registryPath } from '../src/runtime/state-paths.js'
import { makeCnkHome } from '../../daemon/tests/helpers/jsonl-fixture.js'

describe('graceful-shutdown drainAndExit', () => {
  it('waits for in-flight RPCs then resolves', async () => {
    let inFlight = 2
    const finished: number[] = []
    const drain = drainAndExit({
      timeoutMs: 1000,
      countInFlight: () => inFlight,
      onTimeout: () => { throw new Error('should not time out') },
    })
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(1)
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(2)
    await drain
    expect(finished).toEqual([1, 2])
  })

  it('forces exit after timeout', async () => {
    let timedOut = false
    await drainAndExit({ timeoutMs: 50, countInFlight: () => 1, onTimeout: () => { timedOut = true } })
    expect(timedOut).toBe(true)
  })
})

describe('graceful shutdown spec §16 (file cleanup)', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>

  beforeEach(async () => {
    _resetGracefulShutdownForTests()
    fix = await makeCnkHome()
    _resetStoresForTests()
    await bootStores()
  })

  afterEach(async () => {
    await closeStores().catch(() => { /* already closed by gracefulShutdown */ })
    _resetStoresForTests()
    await fix.cleanup()
  })

  it('removes singleton lock dir', async () => {
    await acquireSingletonLock(singletonLockDir())
    await stat(singletonLockDir()) // exists before shutdown
    await gracefulShutdown('sigterm')
    await expect(stat(singletonLockDir())).rejects.toThrow()
  })

  it('removes cnkd.json registry', async () => {
    await writeFile(registryPath(), JSON.stringify({ pid: 1, port: 0 }))
    await stat(registryPath()) // exists before shutdown
    await gracefulShutdown('sigterm')
    await expect(stat(registryPath())).rejects.toThrow()
  })

  it('removes cnkd.sock', async () => {
    await writeFile(sockPath(), '')
    await stat(sockPath()) // exists before shutdown
    await gracefulShutdown('sigterm')
    await expect(stat(sockPath())).rejects.toThrow()
  })

  it('removes cnkd.lock.d.next heal residue', async () => {
    await mkdir(singletonLockDir() + '.next', { recursive: true })
    await stat(singletonLockDir() + '.next') // exists before shutdown
    await gracefulShutdown('sigterm')
    await expect(stat(singletonLockDir() + '.next')).rejects.toThrow()
  })

  it('idempotent — second call is a no-op', async () => {
    await gracefulShutdown('sigterm')
    // _shuttingDown is now true; second call returns immediately
    await expect(gracefulShutdown('sigterm')).resolves.toBeUndefined()
  })

  it('continues cleanup when closeStores has already been called', async () => {
    // Pre-close stores to simulate partial shutdown (e.g., handle.close() already ran)
    await closeStores()
    _resetStoresForTests()
    // gracefulShutdown's closeStores() call on null singletons must not throw
    await writeFile(registryPath(), JSON.stringify({ pid: 1 }))
    await expect(gracefulShutdown('sigterm')).resolves.toBeUndefined()
    // File cleanup must still have run
    await expect(stat(registryPath())).rejects.toThrow()
  })
})
