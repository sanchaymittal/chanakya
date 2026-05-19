import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type TranscriptRowKind =
  | 'metadata'
  | 'user'
  | 'assistant'
  | 'thought'
  | 'tool'
  | 'usage'
  | 'terminal'
  | 'error'
  | 'unknown'

export interface TranscriptRow {
  ts: string | null
  kind: TranscriptRowKind
  eventType: string
  text: string
  data?: Record<string, unknown>
}

export interface Transcript {
  subagentId: string
  rows: TranscriptRow[]
}

function cnkHome(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

function subagentPath(subagentId: string): string {
  return join(cnkHome(), 'subagents', `${subagentId}.jsonl`)
}

function eventRecord(e: unknown): Record<string, unknown> {
  return e && typeof e === 'object' ? e as Record<string, unknown> : {}
}

function eventType(e: Record<string, unknown>): string {
  return typeof e.type === 'string' ? e.type : 'unknown'
}

function textField(e: Record<string, unknown>, key: string): string {
  return typeof e[key] === 'string' ? e[key] : ''
}

function numberField(e: Record<string, unknown>, key: string): number | undefined {
  return typeof e[key] === 'number' ? e[key] : undefined
}

function formatCost(cost: number | undefined): string {
  return cost === undefined ? 'unknown' : `$${cost.toFixed(4)}`
}

export function rowFromEvent(ts: string | null, event: Record<string, unknown>): TranscriptRow {
  const type = eventType(event)
  switch (type) {
    case 'subagent_started': {
      const agent = textField(event, 'agent') || 'unknown'
      const model = textField(event, 'model')
      const cwd = textField(event, 'cwd')
      const intent = textField(event, 'intent')
      return {
        ts,
        kind: 'metadata',
        eventType: type,
        text: `${agent}${model ? ` ${model}` : ''}${cwd ? ` cwd=${cwd}` : ''}${intent ? ` intent=${intent}` : ''}`,
        data: event,
      }
    }
    case 'user_prompt':
      return { ts, kind: 'user', eventType: type, text: textField(event, 'text'), data: event }
    case 'message':
      return { ts, kind: 'assistant', eventType: type, text: textField(event, 'text'), data: event }
    case 'thought':
      return { ts, kind: 'thought', eventType: type, text: textField(event, 'text'), data: event }
    case 'tool_call': {
      const name = textField(event, 'name') || 'tool'
      const callId = textField(event, 'callId')
      return { ts, kind: 'tool', eventType: type, text: `${name}${callId ? ` (${callId})` : ''}`, data: event }
    }
    case 'tool_result': {
      const callId = textField(event, 'callId')
      const isError = event.isError === true ? ' error' : ''
      return { ts, kind: 'tool', eventType: type, text: `result${callId ? ` (${callId})` : ''}${isError}`, data: event }
    }
    case 'usage': {
      const parts = [
        `in=${numberField(event, 'inputTokens') ?? 0}`,
        `out=${numberField(event, 'outputTokens') ?? 0}`,
        `cached=${numberField(event, 'cachedTokens') ?? 0}`,
      ]
      if (typeof event.costUsd === 'number') parts.push(`cost=${formatCost(event.costUsd)}`)
      if (typeof event.numTurns === 'number') parts.push(`turns=${event.numTurns}`)
      if (typeof event.durationMs === 'number') parts.push(`duration=${event.durationMs}ms`)
      return { ts, kind: 'usage', eventType: type, text: parts.join(' '), data: event }
    }
    case 'done':
      return { ts, kind: 'terminal', eventType: type, text: textField(event, 'summary'), data: event }
    case 'error':
    case 'agent_init_failed':
      return { ts, kind: 'error', eventType: type, text: textField(event, 'message') || textField(event, 'reason'), data: event }
    case 'agent_init_started':
    case 'agent_init_ok':
      return { ts, kind: 'metadata', eventType: type, text: type, data: event }
    default:
      return { ts, kind: 'unknown', eventType: type, text: JSON.stringify(event), data: event }
  }
}

export function readTranscript(subagentId: string): Transcript {
  const path = subagentPath(subagentId)
  if (!existsSync(path)) {
    throw new Error(`subagent JSONL not found: ${path}`)
  }
  const rows: TranscriptRow[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line) as { ts?: unknown; event?: unknown }
      rows.push(rowFromEvent(typeof parsed.ts === 'string' ? parsed.ts : null, eventRecord(parsed.event)))
    } catch {
      rows.push({ ts: null, kind: 'unknown', eventType: 'malformed', text: line })
    }
  }
  return { subagentId, rows }
}

export function transcriptFromEvents(subagentId: string, events: readonly unknown[]): Transcript {
  return {
    subagentId,
    rows: events.map((event) => rowFromEvent(null, eventRecord(event))),
  }
}

export function formatTranscriptRowText(row: TranscriptRow): string {
  const label = row.kind === 'terminal'
    ? row.eventType
    : row.kind === 'metadata'
      ? 'meta'
      : row.kind
  const time = row.ts ? `${row.ts} ` : ''
  return `${time}[${label}] ${row.text}`.trimEnd()
}

export function formatTranscriptText(transcript: Transcript): string {
  return transcript.rows
    .map(formatTranscriptRowText)
    .join('\n')
}

export function formatTranscriptJson(transcript: Transcript): string {
  return JSON.stringify(transcript, null, 2)
}
