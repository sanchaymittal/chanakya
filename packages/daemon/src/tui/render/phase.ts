import { openSync, readSync, closeSync, existsSync, statSync, readFileSync } from 'node:fs'
import { jsonlPath } from './paths.js'
import type { AgentEvent, Phase, UsageEvent } from './types.js'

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

export function readAllEvents(subagentId: string): AgentEvent[] {
  let raw: string
  try {
    raw = readFileSync(jsonlPath(subagentId), 'utf8')
  } catch {
    return []
  }
  const out: AgentEvent[] = []
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue
    try {
      const parsed = JSON.parse(line) as { event?: AgentEvent }
      if (parsed.event && typeof parsed.event === 'object' && 'type' in parsed.event) {
        out.push(parsed.event)
      }
    } catch {
      // Malformed JSONL line — skip silently.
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

/**
 * Read ALL events from a subagent's JSONL and return only `usage`-type events.
 *
 * Unlike `tailEvents()` (32KB tail window), this reads the full file. Used by
 * the token accumulator so totals are correct on long-running subagents whose
 * early usage events fall outside the 32KB tail window.
 *
 * JSONL lines have the wrapper shape `{id, ts, event: AgentEvent}`. We parse
 * `parsed.event` to extract usage events — same convention as `tailEvents`.
 *
 * Cost: O(file size). Acceptable because (a) usage events are small (<1KB),
 * (b) JSONL rarely exceeds a few MB, (c) accumulator runs at most every 1s tick.
 * Gracefully skips malformed JSON lines.
 */
export function readAllUsageEvents(subagentId: string): UsageEvent[] {
  let raw: string
  try {
    raw = readFileSync(jsonlPath(subagentId), 'utf8')
  } catch {
    return []
  }
  const out: UsageEvent[] = []
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue
    try {
      const parsed = JSON.parse(line) as { event?: { type?: string; inputTokens?: number; outputTokens?: number; cachedTokens?: number } }
      const ev = parsed.event
      if (ev?.type === 'usage') {
        out.push({
          type: 'usage',
          ...(ev.inputTokens !== undefined ? { inputTokens: ev.inputTokens } : {}),
          ...(ev.outputTokens !== undefined ? { outputTokens: ev.outputTokens } : {}),
          ...(ev.cachedTokens !== undefined ? { cachedTokens: ev.cachedTokens } : {}),
        })
      }
    } catch {
      // Malformed JSONL line — skip silently.
    }
  }
  return out
}
