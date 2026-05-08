import lockfile from 'proper-lockfile'
import fs from 'node:fs'
import { lockPath, sockPath } from './paths.js'
import { readCnkdJson, isVersionMatch } from '../daemon/cnkd-json.js'

export interface EnsureOptions {
  spawnFn: () => Promise<void>
  expectedVersion: string
  isAlive?: (pid: number) => boolean
  isSocketConnectable?: () => boolean
}

function defaultIsAlive(pid: number): boolean { try { process.kill(pid, 0); return true } catch { return false } }
function defaultSockConnectable(): boolean { return fs.existsSync(sockPath()) }

let inflight: Promise<void> | null = null

export async function ensureDaemonRunning(opts: EnsureOptions): Promise<void> {
  if (inflight) return inflight
  inflight = (async () => {
    try {
      if (!fs.existsSync(lockPath())) fs.writeFileSync(lockPath(), '')
      const release = await lockfile.lock(lockPath(), { retries: { retries: 20, factor: 1, minTimeout: 25, maxTimeout: 100 } })
      try {
        const isAlive = opts.isAlive ?? defaultIsAlive
        const sockOk = opts.isSocketConnectable ?? defaultSockConnectable
        const rec = readCnkdJson()
        if (rec && isAlive(rec.pid) && isVersionMatch(rec, opts.expectedVersion) && sockOk()) return
        if (rec && isAlive(rec.pid) && !isVersionMatch(rec, opts.expectedVersion)) {
          try { process.kill(rec.pid, 'SIGTERM') } catch { /* ignore */ }
          const start = Date.now()
          while (Date.now() - start < 30_000 && isAlive(rec.pid)) await new Promise((r) => setTimeout(r, 50))
          if (isAlive(rec.pid)) try { process.kill(rec.pid, 'SIGKILL') } catch { /* ignore */ }
        }
        await opts.spawnFn()
      } finally { await release() }
    } finally { inflight = null }
  })()
  return inflight
}
