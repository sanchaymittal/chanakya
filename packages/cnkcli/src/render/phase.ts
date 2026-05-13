import { openSync, readSync, closeSync, existsSync, statSync } from 'node:fs'
import { jsonlPath } from './paths.js'
import type { AgentEvent, Phase } from './types.js'

const DEFAULT_TAIL_BYTES = 32768

interface RawLine {
  line: string
  parsed: { ts?: string; event?: AgentEvent } | null
}

function readTailLines(subagentId: string, maxBytes: number): RawLine[] {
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
    if (size === 0) return []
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
    return lines.map((line) => {
      try {
        return { line, parsed: JSON.parse(line) as { ts?: string; event?: AgentEvent } }
      } catch {
        return { line, parsed: null }
      }
    })
  } finally {
    closeSync(fd)
  }
}

export function tailEvents(subagentId: string, maxBytes = DEFAULT_TAIL_BYTES): AgentEvent[] {
  const raws = readTailLines(subagentId, maxBytes)
  const out: AgentEvent[] = []
  for (const r of raws) {
    if (r.parsed?.event && typeof r.parsed.event === 'object' && 'type' in r.parsed.event) {
      out.push(r.parsed.event)
    }
  }
  return out
}

export function lastEventTs(subagentId: string, maxBytes = DEFAULT_TAIL_BYTES): string | null {
  const raws = readTailLines(subagentId, maxBytes)
  for (let i = raws.length - 1; i >= 0; i--) {
    const r = raws[i]
    if (r.parsed && typeof r.parsed.ts === 'string') return r.parsed.ts
  }
  return null
}

function readHeadLines(subagentId: string, maxBytes: number): RawLine[] {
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
    if (size === 0) return []
    const readLen = Math.min(size, maxBytes)
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, 0)  // offset 0 = start of file
    const text = buf.toString('utf8')
    const lines = text.split('\n').filter((l) => l.length > 0)
    return lines.map((line) => {
      try {
        return { line, parsed: JSON.parse(line) as { ts?: string; event?: AgentEvent } }
      } catch {
        return { line, parsed: null }
      }
    })
  } finally {
    closeSync(fd)
  }
}

export function firstEventTs(subagentId: string, maxBytes = 4096): string | null {
  const raws = readHeadLines(subagentId, maxBytes)
  if (raws.length === 0) return null
  const first = raws[0]
  if (first.parsed && typeof first.parsed.ts === 'string') return first.parsed.ts
  return null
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
