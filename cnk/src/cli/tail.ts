import chokidar from 'chokidar'
import fs from 'node:fs'
import path from 'node:path'
import { jsonlDir } from '../client/paths.js'
import { TERMINAL_TYPES } from '../subagent-store.js'

export type StopFn = () => void

export function tailFile(subagentId: string, onEvent: (evt: unknown) => void): StopFn {
  const file = path.join(jsonlDir(), `${subagentId}.jsonl`)
  let cursor = 0
  const flush = (): void => {
    if (!fs.existsSync(file)) return
    const stat = fs.statSync(file)
    if (stat.size <= cursor) return
    const buf = Buffer.alloc(stat.size - cursor)
    // Important #11 — wrap readSync in try/finally so an EBADF/EIO during
    // read does not leak the fd. closeSync is in finally.
    const fd = fs.openSync(file, 'r')
    try {
      fs.readSync(fd, buf, 0, buf.length, cursor)
    } finally {
      fs.closeSync(fd)
    }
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

/** True when the JSONL line represents a terminal event. The legacy
 * subagent-store wraps payload as `{id, ts, event: {type, ...}}`; we also
 * accept the unwrapped CE-envelope shape `{type: '...terminal.v1'}` for
 * forward compat (Important #10 — fix mismatch with JSONL store output). */
function isTerminal(evt: unknown): boolean {
  const e = evt as { type?: string; event?: { type?: string } }
  if (e.type === 'dev.cnk.subagent.terminal.v1') return true
  if (e.event?.type && TERMINAL_TYPES.has(e.event.type)) return true
  return false
}

export async function runTailCli(args: string[]): Promise<number> {
  const id = args[0]
  if (!id) { process.stderr.write('usage: cnk tail <subagentId>\n'); return 1 }
  await new Promise<void>((resolve) => {
    const stop = tailFile(id, (evt) => {
      process.stdout.write(JSON.stringify(evt) + '\n')
      if (isTerminal(evt)) { stop(); resolve() }
    })
    process.on('SIGINT', () => { stop(); resolve() })
  })
  return 0
}
