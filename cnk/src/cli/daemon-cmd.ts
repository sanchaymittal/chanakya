import { startDaemon } from '../daemon/index.js'
import { sockPath } from '../client/paths.js'
import { reAttachSubagents } from '../daemon/re-attach.js'
import fs from 'node:fs'
import { logPath } from '../client/paths.js'

export async function runDaemonCli(argv: string[]): Promise<number> {
  const sub = argv[0] ?? 'start'
  if (sub === 'start') {
    const detach = argv.includes('--detach')
    if (detach) { process.stdout.write(`cnk daemon starting at ${sockPath()}\n`) }
    const handle = await startDaemon({ socketPath: sockPath() })
    await reAttachSubagents({ sealCrashed: async (id) => fs.appendFileSync(logPath(), `seal ${id}\n`) })
    process.on('SIGTERM', () => { void handle.close().then(() => process.exit(0)) })
    process.on('SIGINT', () => { void handle.close().then(() => process.exit(0)) })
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
