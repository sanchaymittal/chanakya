import chokidar from 'chokidar'
import fs from 'node:fs'
import path from 'node:path'
import { jsonlDir } from '../client/paths.js'

export type StopFn = () => void

export function tailFile(subagentId: string, onEvent: (evt: unknown) => void): StopFn {
  const file = path.join(jsonlDir(), `${subagentId}.jsonl`)
  let cursor = 0
  const flush = (): void => {
    if (!fs.existsSync(file)) return
    const stat = fs.statSync(file)
    if (stat.size <= cursor) return
    const buf = Buffer.alloc(stat.size - cursor)
    const fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, buf.length, cursor)
    fs.closeSync(fd)
    cursor = stat.size
    for (const line of buf.toString('utf8').split('\n')) {
      if (line.length === 0) continue
      try { onEvent(JSON.parse(line)) } catch { /* skip malformed */ }
    }
  }
  flush()
  const watcher = chokidar.watch(file, { persistent: true, usePolling: process.platform === 'darwin' })
  watcher.on('change', flush).on('add', flush)
  return (): void => { void watcher.close() }
}

export async function runTailCli(args: string[]): Promise<number> {
  const id = args[0]
  if (!id) { process.stderr.write('usage: cnk tail <subagentId>\n'); return 1 }
  await new Promise<void>((resolve) => {
    const stop = tailFile(id, (evt) => {
      process.stdout.write(JSON.stringify(evt) + '\n')
      const e = evt as { type?: string }
      if (e.type === 'dev.cnk.subagent.terminal.v1') { stop(); resolve() }
    })
    process.on('SIGINT', () => { stop(); resolve() })
  })
  return 0
}
