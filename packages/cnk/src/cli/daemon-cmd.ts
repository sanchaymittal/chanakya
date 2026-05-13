import { startDaemon } from '../daemon/index.js'
import { sockPath } from '../client/paths.js'
import { reAttachSubagents } from '../daemon/re-attach.js'
import { drainAndExit } from '../daemon/graceful-shutdown.js'
import fs from 'node:fs'
import { logPath } from '../client/paths.js'

const DRAIN_TIMEOUT_MS = 30_000

export async function runDaemonCli(argv: string[]): Promise<number> {
  const sub = argv[0] ?? 'start'
  if (sub === 'start') {
    const detach = argv.includes('--detach')
    if (detach) { process.stdout.write(`cnk daemon starting at ${sockPath()}\n`) }
    const handle = await startDaemon({ socketPath: sockPath() })
    await reAttachSubagents({ sealCrashed: async (id) => fs.appendFileSync(logPath(), `seal ${id}\n`) })
    // Important #6.6 — graceful shutdown: drain in-flight RPCs before close,
    // SIGKILL escalation if drain exceeds 30s. Also unlinks cnkd.json so
    // client spawn.ts doesn't trust a stale registry on next launch.
    const { unlinkCnkdJson } = await import('../daemon/cnkd-json.js')
    const shutdown = (): void => {
      void (async (): Promise<void> => {
        await drainAndExit({
          countInFlight: () => handle.inFlightCount(),
          timeoutMs: DRAIN_TIMEOUT_MS,
          onTimeout: () => fs.appendFileSync(logPath(), `drain timeout after ${DRAIN_TIMEOUT_MS}ms; forcing close\n`),
        })
        await handle.close()
        unlinkCnkdJson()
        process.exit(0)
      })()
    }
    // Daemon hardening — Important #14: log unhandled errors instead of dying
    // silently. Don't process.exit; let supervisor re-spawn via spawn lockfile.
    process.on('uncaughtException', (err) => {
      fs.appendFileSync(logPath(), `uncaughtException ${err.stack ?? err}\n`)
    })
    process.on('unhandledRejection', (reason) => {
      fs.appendFileSync(logPath(), `unhandledRejection ${reason instanceof Error ? reason.stack : String(reason)}\n`)
    })
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
    await new Promise(() => { /* run until signaled */ })
    return 0
  }
  if (sub === 'stop') {
    const { readCnkdJson } = await import('../daemon/cnkd-json.js')
    const rec = readCnkdJson()
    if (!rec) { process.stderr.write('no daemon running\n'); return 1 }
    try { process.kill(rec.pid, 'SIGTERM') } catch { /* already dead */ }
    return 0
  }
  if (sub === 'status') {
    const { readCnkdJson } = await import('../daemon/cnkd-json.js')
    const rec = readCnkdJson()
    process.stdout.write(rec ? JSON.stringify(rec) + '\n' : 'not running\n')
    return 0
  }
  process.stderr.write('usage: cnk daemon (start|stop|status)\n')
  return 1
}
