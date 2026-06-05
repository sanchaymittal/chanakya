import fs from 'node:fs'
import net from 'node:net'
import { createRequire } from 'node:module'
import { homeCnk, singletonLockDir, sockPath } from './state-paths.js'
import { readCnkdJson, isVersionMatch, unlinkCnkdJson } from '../daemon/cnkd-json.js'
import {
  acquireSingletonLock,
  releaseSingletonLock,
  firstBootHousekeeping,
  writeSingletonLockOwner,
} from '../daemon/singleton-lock.js'
import { resolveCnkCliEntrypoint } from './entrypoints.js'
import { ensurePrivateDir } from './private-state.js'
import { buildDaemonSpawnEnv, spawnBunDetached } from './process.js'

const _require = createRequire(import.meta.url)
const cnkPkg = _require('../../package.json') as { version: string }
export const expectedCnkVersion = cnkPkg.version

export interface EnsureOptions {
  spawnFn?: () => Promise<number | void>
  expectedVersion?: string
  isAlive?: (pid: number) => boolean
  /** Async connect-probe; default uses real net.connect attempt against UDS path. */
  isSocketConnectable?: () => Promise<boolean>
  readyTimeoutMs?: number
}

function defaultIsAlive(pid: number): boolean { try { process.kill(pid, 0); return true } catch { return false } }

async function probeSockConnectable(): Promise<boolean> {
  const p = sockPath()
  if (!fs.existsSync(p)) return false
  return await new Promise<boolean>((resolve) => {
    const c = net.connect(p)
    const done = (ok: boolean): void => { try { c.destroy() } catch { /* ignore */ } resolve(ok) }
    c.once('connect', () => done(true))
    c.once('error', () => done(false))
  })
}

async function waitForReady(timeoutMs: number, expectedVersion: string, isAlive: (pid: number) => boolean): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const rec = readCnkdJson()
    if (rec && isAlive(rec.pid) && isVersionMatch(rec, expectedVersion) && (await probeSockConnectable())) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

let inflight: Promise<void> | null = null

/**
 * Block until an existing daemon (owned by a sibling process that holds the
 * singleton lock) becomes ready: cnkd.json present + pid alive + sock
 * connectable. Polls every 50ms, throws after timeoutMs with diagnostics.
 *
 * P1 fix (PR #425): pre-fix code returned immediately on !acquired. The
 * legacy proper-lockfile gave 2-3s retry; without it, the non-acquirer's
 * next step (UDS connect) raced ahead of the spawning process and failed.
 */
async function waitForExistingDaemonReady(
  timeoutMs: number,
  expectedVersion: string,
  isAlive: (pid: number) => boolean,
  sockOk: () => Promise<boolean>,
): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const rec = readCnkdJson()
    if (rec && isAlive(rec.pid) && isVersionMatch(rec, expectedVersion) && (await sockOk())) return
    await new Promise((r) => setTimeout(r, 50))
  }
  const lastRec = readCnkdJson()
  const diag = lastRec
    ? `pid=${lastRec.pid} alive=${isAlive(lastRec.pid)} sock=${fs.existsSync(sockPath())}`
    : 'no cnkd.json after wait'
  throw new Error(`cnk daemon (owned by another process) failed to become ready within timeout (${diag})`)
}

async function spawnDaemon(): Promise<number | undefined> {
  const child = spawnBunDetached([resolveCnkCliEntrypoint(), 'daemon', 'start', '--detach'], {
    env: buildDaemonSpawnEnv({
      ...process.env,
      CNK_DAEMON_CHILD: '1',
      CNK_DAEMON_BOOTSTRAP_PARENT_PID: String(process.pid),
    }),
  })
  return child.pid
}

export async function ensureDaemonRunning(opts: EnsureOptions = {}): Promise<void> {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      // Ensure ~/.cnk/ exists before any lock/cnkd.json writes.
      await ensurePrivateDir(homeCnk())
      // §10.2 first-boot housekeeping: removes legacy proper-lockfile file +
      // stale SQLite DB files left by pre-JSONL versions.
      await firstBootHousekeeping(homeCnk())
      const isAlive = opts.isAlive ?? defaultIsAlive
      const sockOk = opts.isSocketConnectable ?? probeSockConnectable
      const readyTimeoutMs = opts.readyTimeoutMs ?? 60_000
      const lockDir = singletonLockDir()
      const { acquired } = await acquireSingletonLock(lockDir)

      const version = opts.expectedVersion ?? expectedCnkVersion

      if (!acquired) {
        // Another process is spawning the daemon. Wait for it to become
        // ready instead of returning immediately (pre-fix bug: caller then
        // raced ahead to UDS connect against a half-spawned daemon).
        await waitForExistingDaemonReady(readyTimeoutMs, version, isAlive, sockOk)
        return
      }
      let shouldReleaseLock = true
      try {
        const rec = readCnkdJson()
        if (rec && isAlive(rec.pid) && isVersionMatch(rec, version) && (await sockOk())) return
        if (rec && isAlive(rec.pid) && !isVersionMatch(rec, version)) {
          try { process.kill(rec.pid, 'SIGTERM') } catch { /* ignore */ }
          const start = Date.now()
          while (Date.now() - start < 30_000 && isAlive(rec.pid)) await new Promise((r) => setTimeout(r, 50))
          if (isAlive(rec.pid)) try { process.kill(rec.pid, 'SIGKILL') } catch { /* ignore */ }
        }
        // HEAL STALE REGISTRY (per 2026-05-14 incident): when cnkd.json points
        // at a dead pid OR sock is unconnectable, the persisted state is lying
        // about a running daemon. Unlink both so the new daemon's listen()
        // doesn't hit EADDRINUSE on the stale sock and the new writeCnkdJson()
        // overwrites cleanly. Idempotent — both unlinks tolerate ENOENT.
        if (rec && !isAlive(rec.pid)) {
          unlinkCnkdJson()
          try { fs.unlinkSync(sockPath()) } catch { /* already gone */ }
        }
        // Use the centralized Bun runtime launcher if no spawnFn is provided.
        const spawnedPid = await (opts.spawnFn ?? spawnDaemon)()
        if (spawnedPid && spawnedPid > 0) {
          await writeSingletonLockOwner(lockDir, spawnedPid)
          shouldReleaseLock = false
        }
        if (!opts.isSocketConnectable) {
          // 60s timeout: cold-start with large JSONL state (1k+ subagent
          // records) routinely takes 15-30s on macOS. Daemon writes cnkd.json
          // up-front so most of the wait is for sockOk to flip true.
          const ready = await waitForReady(readyTimeoutMs, version, isAlive)
          if (!ready) {
            const lastRec = readCnkdJson()
            const diag = lastRec
              ? `pid=${lastRec.pid} alive=${isAlive(lastRec.pid)} sock=${fs.existsSync(sockPath())}`
              : 'no cnkd.json after spawn'
            throw new Error(`cnk daemon failed to become ready within timeout (${diag})`)
          }
        }
      } finally {
        if (shouldReleaseLock) {
          await releaseSingletonLock(lockDir)
        }
      }
    } finally { inflight = null }
  })()
  return inflight
}
