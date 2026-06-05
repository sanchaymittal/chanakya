// packages/daemon/src/daemon/singleton-lock.ts
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chmodPrivateFile } from '../runtime/private-state.js'

export interface AcquireResult { acquired: boolean; ownerPid: number }

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function acquireSingletonLock(lockDir: string, retried = false): Promise<AcquireResult> {
  try {
    await mkdir(lockDir, { recursive: false, mode: 0o700 })
    await writeSingletonLockOwner(lockDir, process.pid)
    return { acquired: true, ownerPid: process.pid }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
    const pidStr = await readFile(join(lockDir, 'pid'), 'utf8').catch(() => '')
    const existingPid = parseInt(pidStr.trim(), 10)
    if (existingPid && isAlive(existingPid)) return { acquired: false, ownerPid: existingPid }
    // stale — heal then retry once
    if (retried) return { acquired: false, ownerPid: existingPid || -1 }
    await rm(lockDir, { recursive: true, force: true })
    return acquireSingletonLock(lockDir, true)
  }
}

export async function readSingletonLockOwner(lockDir: string): Promise<number | null> {
  const pidStr = await readFile(join(lockDir, 'pid'), 'utf8').catch(() => '')
  const pid = parseInt(pidStr.trim(), 10)
  return Number.isFinite(pid) && pid > 0 ? pid : null
}

export async function writeSingletonLockOwner(lockDir: string, pid: number): Promise<void> {
  await writeFile(join(lockDir, 'pid'), String(pid), { mode: 0o600 })
  await chmodPrivateFile(join(lockDir, 'pid'))
}

export async function releaseSingletonLock(lockDir: string): Promise<void> {
  await rm(lockDir, { recursive: true, force: true })
}

/** §10.2 first-boot housekeeping. Removes legacy proper-lockfile file + heal residue. */
export async function firstBootHousekeeping(homeCnkDir: string): Promise<void> {
  await rm(join(homeCnkDir, 'cnkd.lock'), { force: true }) // legacy FILE
  await rm(join(homeCnkDir, 'cnkd.lock.d.next'), { recursive: true, force: true })
  for (const stale of ['cnk.db', 'cnk.db-wal', 'cnk.db-shm']) {
    await rm(join(homeCnkDir, stale), { force: true })
  }
}
