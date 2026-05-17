import chokidar from 'chokidar'
import fs from 'node:fs'
import path from 'node:path'
import { subagentsDir } from '@sanchaymittal/cnk-runtime'
import { TERMINAL_TYPES } from '@sanchaymittal/cnk-storage'

export type StopFn = () => void

export function tailFile(subagentId: string, onEvent: (evt: unknown) => void): StopFn {
  const file = path.join(subagentsDir(), `${subagentId}.jsonl`)
  let cursor = 0
  const flush = (): void => {
    if (!fs.existsSync(file)) return
    // Open first, then fstat the same fd — closes the TOCTOU window where
    // a truncation between statSync and openSync would leave us reading
    // past the file end and silently advancing cursor past EOF (sub-80
    // re-review finding B). Also consult readSync's return value so a
    // partial read does not advance cursor past the bytes we actually got.
    let fd: number
    try { fd = fs.openSync(file, 'r') } catch { return }
    try {
      const size = fs.fstatSync(fd).size
      if (size <= cursor) return
      const buf = Buffer.alloc(size - cursor)
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, cursor)
      if (bytesRead <= 0) return
      cursor += bytesRead
      const slice = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead)
      for (const line of slice.toString('utf8').split('\n')) {
        if (line.length === 0) continue
        try { onEvent(JSON.parse(line)) } catch { /* skip malformed */ }
      }
    } finally {
      fs.closeSync(fd)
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
