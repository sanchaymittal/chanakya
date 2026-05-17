import { openSync, readSync, closeSync, existsSync, statSync } from 'node:fs'
import { jsonlPath } from './paths.js'
import type { AgentEvent } from './types.js'

const HEAD_BYTES = 4096

interface IntentCacheEntry {
  mtimeMs: number
  intent: string | null
}

const cache = new Map<string, IntentCacheEntry>()

/** Read first 4KB of JSONL, extract intent from subagent_started event if present. */
export function readIntent(subagentId: string): string | null {
  const path = jsonlPath(subagentId)
  if (!existsSync(path)) return null
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return null
  }
  try {
    const size = statSync(path).size
    if (size === 0) return null
    const readLen = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, 0)
    const text = buf.toString('utf8')
    const firstLine = text.split('\n').find((l) => l.length > 0)
    if (!firstLine) return null
    try {
      const parsed = JSON.parse(firstLine) as { event?: AgentEvent }
      const e = parsed.event
      if (e && e.type === 'subagent_started' && 'intent' in e && typeof e.intent === 'string') {
        return e.intent
      }
      return null
    } catch {
      return null
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Cached read; cache keyed by (subagentId, mtimeMs).
 *
 * PERF NOTE: For ACTIVE subagents whose JSONL is being appended to at multi-Hz
 * rate, mtimeMs ticks → cache misses every render. With 5 active subagents and
 * 10 renders/sec, this reads 50 files/sec. Bounded (each read ~1 KB head) and
 * acceptable for current use, but if "cnkcli is slow under many active
 * subagents" is reported, this is the suspect.
 */
export function getIntent(subagentId: string, mtimeMs: number): string | null {
  const hit = cache.get(subagentId)
  if (hit && hit.mtimeMs === mtimeMs) return hit.intent
  const intent = readIntent(subagentId)
  cache.set(subagentId, { mtimeMs, intent })
  return intent
}

/** Test-only: clear cache between tests. */
export function _clearIntentCache(): void {
  cache.clear()
}
