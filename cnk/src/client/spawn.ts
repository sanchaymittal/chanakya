import lockfile from 'proper-lockfile'
import fs from 'node:fs'
import net from 'node:net'
import { lockPath, sockPath, ensureStateDir } from './paths.js'
import { readCnkdJson, isVersionMatch } from '../daemon/cnkd-json.js'

export interface EnsureOptions {
  spawnFn: () => Promise<void>
  expectedVersion: string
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

export async function ensureDaemonRunning(opts: EnsureOptions): Promise<void> {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      // Important #7 — ensure ~/.cnk/ exists before any lockfile/cnkd.json writes.
      ensureStateDir()
      if (!fs.existsSync(lockPath())) fs.writeFileSync(lockPath(), '')
      const release = await lockfile.lock(lockPath(), { retries: { retries: 20, factor: 1, minTimeout: 25, maxTimeout: 100 } })
      try {
        const isAlive = opts.isAlive ?? defaultIsAlive
        // Important #8 — connect-probe (not just existsSync) so a stale
        // socket file from a crashed daemon triggers respawn.
        const sockOk = opts.isSocketConnectable ?? probeSockConnectable
        const rec = readCnkdJson()
        if (rec && isAlive(rec.pid) && isVersionMatch(rec, opts.expectedVersion) && (await sockOk())) return
        if (rec && isAlive(rec.pid) && !isVersionMatch(rec, opts.expectedVersion)) {
          try { process.kill(rec.pid, 'SIGTERM') } catch { /* ignore */ }
          const start = Date.now()
          while (Date.now() - start < 30_000 && isAlive(rec.pid)) await new Promise((r) => setTimeout(r, 50))
          if (isAlive(rec.pid)) try { process.kill(rec.pid, 'SIGKILL') } catch { /* ignore */ }
        }
        await opts.spawnFn()
        if (!opts.isSocketConnectable) {
          const ready = await waitForReady(opts.readyTimeoutMs ?? 5000, opts.expectedVersion, isAlive)
          if (!ready) throw new Error('cnk daemon failed to become ready within timeout')
        }
      } finally { await release() }
    } finally { inflight = null }
  })()
  return inflight
}
