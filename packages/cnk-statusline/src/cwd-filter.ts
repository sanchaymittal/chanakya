import { openSync, readSync, closeSync, existsSync } from 'node:fs'
import { jsonlPath } from './paths.js'

const FIRST_LINE_BYTES = 4096

export function firstLineCwd(subagentId: string): string | null {
  const path = jsonlPath(subagentId)
  if (!existsSync(path)) return null
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return null
  }
  try {
    const buf = Buffer.alloc(FIRST_LINE_BYTES)
    const n = readSync(fd, buf, 0, FIRST_LINE_BYTES, 0)
    if (n === 0) return null
    const text = buf.slice(0, n).toString('utf8')
    const newlineIdx = text.indexOf('\n')
    const line = newlineIdx >= 0 ? text.slice(0, newlineIdx) : text
    if (line.length === 0) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return null
    }
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'event' in parsed &&
      typeof (parsed as { event: unknown }).event === 'object' &&
      (parsed as { event: { type?: unknown; cwd?: unknown } }).event.type === 'subagent_started' &&
      typeof (parsed as { event: { cwd?: unknown } }).event.cwd === 'string'
    ) {
      return (parsed as { event: { cwd: string } }).event.cwd
    }
    return null
  } finally {
    closeSync(fd)
  }
}
