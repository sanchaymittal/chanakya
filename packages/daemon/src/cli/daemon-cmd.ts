import { startDaemon } from '../daemon/index.js'
import {
  appendPrivateFileSync,
  daemonLogPath,
  ensureDaemonRunning,
  readCnkdJson,
  sockPath,
  unlinkCnkdJson,
  type CnkdJson,
} from '@sanchaymittal/cnk-runtime'
import { reAttachSubagents } from '../daemon/re-attach.js'
import { drainAndExit, gracefulShutdown } from '@sanchaymittal/cnk-runtime'
import { closeStores } from '@sanchaymittal/cnk-event'
import fs from 'node:fs'
import net from 'node:net'

const DRAIN_TIMEOUT_MS = 30_000
type ShutdownReason = 'sigterm' | 'sigint' | 'rpc'

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function isSocketConnectable(path: string): Promise<boolean> {
  if (!fs.existsSync(path)) return false
  return await new Promise<boolean>((resolve) => {
    const client = net.connect(path)
    let settled = false
    let timeout: ReturnType<typeof setTimeout>
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      client.removeAllListeners()
      client.destroy()
      resolve(ok)
    }
    timeout = setTimeout(() => done(false), 500)
    client.once('connect', () => done(true))
    client.once('error', () => done(false))
  })
}

async function cleanupStaleDaemonState(rec?: CnkdJson): Promise<void> {
  unlinkCnkdJson()
  for (const path of new Set([rec?.sockPath, sockPath()])) {
    if (!path) continue
    if (await isSocketConnectable(path)) continue
    try { fs.unlinkSync(path) } catch { /* already gone */ }
  }
}

export async function runDaemonCli(argv: string[]): Promise<number> {
  const sub = argv[0] ?? 'start'
  if (sub === 'start') {
    const detach = argv.includes('--detach')
    const child = process.env.CNK_DAEMON_CHILD === '1'
    if (detach && !child) {
      process.stdout.write(`cnk daemon starting at ${sockPath()}\n`)
      await ensureDaemonRunning()
      return 0
    }
    if (detach) { process.stdout.write(`cnk daemon starting at ${sockPath()}\n`) }
    let handle: Awaited<ReturnType<typeof startDaemon>>
    let shuttingDown = false
    const beginShutdown = (reason: ShutdownReason): void => {
      if (shuttingDown) return
      shuttingDown = true
      void (async (): Promise<void> => {
        // §16 step 2: drain in-flight RPCs (30s budget)
        await drainAndExit({
          countInFlight: () => handle.inFlightCount(),
          timeoutMs: DRAIN_TIMEOUT_MS,
          onTimeout: () => appendPrivateFileSync(daemonLogPath(), `drain timeout after ${DRAIN_TIMEOUT_MS}ms; forcing close\n`),
        })
        // §16 step 1: stop RPC server + GC tick (stopRpc also unlinks sock)
        await handle.close()
        // §16 step 3: flush stores before the low-level runtime cleanup.
        await closeStores()
        // §16 steps 4–8: release lock + remove cnkd.json/sock/lock residue
        await gracefulShutdown(reason)
        process.exit(0)
      })()
    }
    handle = await startDaemon({ socketPath: sockPath(), onShutdown: () => beginShutdown('rpc') })
    await reAttachSubagents({ sealCrashed: async (id) => appendPrivateFileSync(daemonLogPath(), `seal ${id}\n`) })
    // Important #6.6 — graceful shutdown: drain in-flight RPCs before close
    // (spec §16 steps 1+2), then centralized file cleanup via gracefulShutdown
    // (spec §16 steps 3–8). handle.close() covers stopRpc + stopGcTick; the
    // closeStores() inside gracefulShutdown is a belt-and-suspenders flush
    // (closeStores is idempotent/null-safe). process.once ensures the handler
    // fires at most once even if both SIGTERM and SIGINT arrive.
    // Daemon hardening — Important #14: log unhandled errors instead of dying
    // silently. Don't process.exit; let supervisor re-spawn via spawn lockfile.
    process.on('uncaughtException', (err) => {
      appendPrivateFileSync(daemonLogPath(), `uncaughtException ${err.stack ?? err}\n`)
    })
    process.on('unhandledRejection', (reason) => {
      appendPrivateFileSync(daemonLogPath(), `unhandledRejection ${reason instanceof Error ? reason.stack : String(reason)}\n`)
    })
    process.once('SIGTERM', () => beginShutdown('sigterm'))
    process.once('SIGINT', () => beginShutdown('sigint'))
    await new Promise(() => { /* run until signaled */ })
    return 0
  }
  if (sub === 'stop') {
    const rec = readCnkdJson()
    if (!rec) { process.stderr.write('no daemon running\n'); return 1 }
    if (!isAlive(rec.pid)) {
      await cleanupStaleDaemonState(rec)
      process.stderr.write('no daemon running\n')
      return 1
    }
    try { process.kill(rec.pid, 'SIGTERM') } catch { /* already dead */ }
    return 0
  }
  if (sub === 'status') {
    const rec = readCnkdJson()
    if (!rec) {
      await cleanupStaleDaemonState()
      process.stdout.write('not running\n')
      return 1
    }
    if (!isAlive(rec.pid)) {
      await cleanupStaleDaemonState(rec)
      process.stdout.write('not running\n')
      return 1
    }
    if (!(await isSocketConnectable(rec.sockPath))) {
      process.stdout.write('starting\n')
      return 1
    }
    process.stdout.write(JSON.stringify(rec) + '\n')
    return 0
  }
  process.stderr.write('usage: cnk daemon (start|stop|status)\n')
  return 1
}
