// packages/daemon/tests/singleton-lock.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, readFile, stat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireSingletonLock, releaseSingletonLock } from '../src/daemon/singleton-lock'

describe('singletonLock', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-lock-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('acquires when lockdir absent', async () => {
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('writes pid file with mode 0o600', async () => {
    await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    const s = await stat(join(dir, 'cnkd.lock.d', 'pid'))
    expect(s.mode & 0o777).toBe(0o600)
    const pid = parseInt(await readFile(join(dir, 'cnkd.lock.d', 'pid'), 'utf8'))
    expect(pid).toBe(process.pid)
  })

  test('lockdir created with mode 0o700', async () => {
    await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    const s = await stat(join(dir, 'cnkd.lock.d'))
    expect(s.mode & 0o777).toBe(0o700)
  })

  test('refuses acquire when owner is alive', async () => {
    // simulate an alive owner: write our own pid (kill(self, 0) succeeds)
    await mkdir(join(dir, 'cnkd.lock.d'), { mode: 0o700 })
    await writeFile(join(dir, 'cnkd.lock.d', 'pid'), String(process.pid), { mode: 0o600 })
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(false)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('heals stale lockdir (dead owner pid) and acquires', async () => {
    await mkdir(join(dir, 'cnkd.lock.d'), { mode: 0o700 })
    // PID 9999999 nearly guaranteed dead
    await writeFile(join(dir, 'cnkd.lock.d', 'pid'), '9999999', { mode: 0o600 })
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('release removes lockdir + pid file (idempotent)', async () => {
    const lockDir = join(dir, 'cnkd.lock.d')
    await acquireSingletonLock(lockDir)
    await releaseSingletonLock(lockDir)
    await expect(stat(lockDir)).rejects.toThrow()
    await releaseSingletonLock(lockDir) // idempotent
  })

  test('first-boot housekeeping: unlinks legacy cnkd.lock FILE before mkdir', async () => {
    // legacy proper-lockfile uses cnkd.lock as a FILE
    await writeFile(join(dir, 'cnkd.lock'), 'legacy-content')
    const { firstBootHousekeeping } = await import('../src/daemon/singleton-lock')
    await firstBootHousekeeping(dir)
    await expect(stat(join(dir, 'cnkd.lock'))).rejects.toThrow() // FILE gone
    // now acquire works
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
  })

  test('first-boot housekeeping: removes lockdir .next residue from interrupted heal', async () => {
    await mkdir(join(dir, 'cnkd.lock.d.next'), { mode: 0o700 })
    const { firstBootHousekeeping } = await import('../src/daemon/singleton-lock')
    await firstBootHousekeeping(dir)
    await expect(stat(join(dir, 'cnkd.lock.d.next'))).rejects.toThrow()
  })
})
