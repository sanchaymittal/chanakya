import { openSync, readSync, closeSync, existsSync, statSync } from 'node:fs'
import { jsonlPath } from './paths.js'
import type { AgentEvent, Phase } from './types.js'

const DEFAULT_TAIL_BYTES = 8192

export function tailEvents(subagentId: string, maxBytes = DEFAULT_TAIL_BYTES): AgentEvent[] {
  const path = jsonlPath(subagentId)
  if (!existsSync(path)) return []
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return []
  }
  try {
    const size = statSync(path).size
    const readLen = Math.min(size, maxBytes)
    const start = size - readLen
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, start)
    let text = buf.toString('utf8')
    if (start > 0) {
      const firstNl = text.indexOf('\n')
      text = firstNl >= 0 ? text.slice(firstNl + 1) : ''
    }
    const lines = text.split('\n').filter((l) => l.length > 0)
    const out: AgentEvent[] = []
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { event?: AgentEvent }
        if (parsed.event && typeof parsed.event === 'object' && 'type' in parsed.event) {
          out.push(parsed.event)
        }
      } catch {
        continue
      }
    }
    return out
  } finally {
    closeSync(fd)
  }
}

export function lastEventTs(subagentId: string): string | null {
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
    const readLen = Math.min(size, 1024)
    const start = size - readLen
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, start)
    const text = buf.toString('utf8')
    const lines = text.split('\n').filter((l) => l.length > 0)
    if (lines.length === 0) return null
    const last = lines[lines.length - 1]
    try {
      const parsed = JSON.parse(last) as { ts?: string }
      return typeof parsed.ts === 'string' ? parsed.ts : null
    } catch {
      return null
    }
  } finally {
    closeSync(fd)
  }
}

export function classifyPhase(events: AgentEvent[]): Phase {
  if (events.length === 0) return 'thinking'

  const seenResults = new Set<string>()
  const openCalls = new Set<string>()
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'tool_result') seenResults.add(e.callId)
    else if (e.type === 'tool_call' && !seenResults.has(e.callId)) {
      openCalls.add(e.callId)
    }
  }
  if (openCalls.size > 0) return 'tool'

  // init only if no later meaningful events
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (
      e.type === 'agent_init_started' ||
      e.type === 'agent_init_ok' ||
      e.type === 'agent_init_failed'
    ) {
      const laterMeaningful = events
        .slice(i + 1)
        .some((x) => ['thought', 'message', 'tool_call', 'tool_result'].includes(x.type))
      if (!laterMeaningful) return 'init'
    }
  }

  return 'thinking'
}
