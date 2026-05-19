import React from 'react'
import type { AgentEvent } from '../render/types.js'
import { theme } from './theme.js'

export const MAX_TAIL_ROWS = 10

const STREAM_TEXT = '#ffffff'
const STREAM_DIM = '#8a8f98'

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  return normalized.split('\n')
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value)
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function renderLines(lines: string[], key: string, tone: 'body' | 'dim' | 'err' = 'body'): React.ReactNode {
  const fg = tone === 'err' ? theme.err : tone === 'dim' ? STREAM_DIM : STREAM_TEXT
  return (
    <box key={key} flexDirection="column">
      {lines.length === 0 ? <text fg={fg}>{' '}</text> : lines.map((line, i) => (
        <text key={`${key}-${i}`} fg={fg}>{line.length > 0 ? line : ' '}</text>
      ))}
    </box>
  )
}

function renderKeyValues(key: string, label: string, lines: string[], tone: 'body' | 'dim' | 'err' = 'body'): React.ReactNode {
  return (
    <box key={key} flexDirection="column">
      <text fg={STREAM_DIM}>{label}</text>
      {renderLines(lines, `${key}-body`, tone)}
    </box>
  )
}

function prettyValue(value: unknown): string {
  if (value === undefined) return ''
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return safeJson(value)
}

function renderToolCall(e: Extract<AgentEvent, { type: 'tool_call' }>, key: number): React.ReactNode {
  const header = `${e.name ?? 'tool'}${e.callId ? ` · ${e.callId}` : ''}`
  const body: string[] = []
  if (e.args && Object.keys(e.args).length > 0) {
    body.push('args:')
    body.push(...splitLines(safeJson(e.args)))
  }
  if (body.length === 0) body.push(' ')
  return renderKeyValues(`tool-call-${key}`, header, body, 'body')
}

function renderToolResult(e: Extract<AgentEvent, { type: 'tool_result' }>, key: number): React.ReactNode {
  const header = `${e.callId}${e.isError ? ' · error' : ''}`
  const body: string[] = []
  if (e.result !== undefined) {
    body.push('result:')
    body.push(...splitLines(safeJson(e.result)))
  }
  if (body.length === 0) body.push(' ')
  return renderKeyValues(`tool-result-${key}`, header, body, e.isError ? 'err' : 'body')
}

function renderUsage(e: Extract<AgentEvent, { type: 'usage' }>, key: number): React.ReactNode {
  const inTokens = e.inputTokens ?? 0
  const outTokens = e.outputTokens ?? 0
  const cached = e.cachedTokens ?? 0
  const reasoning = e.reasoningOutputTokens ?? 0
  const total = inTokens + outTokens + cached + reasoning
  const parts = [
    `in=${inTokens}`,
    `out=${outTokens}`,
    `cached=${cached}`,
  ]
  if (reasoning > 0) parts.push(`reasoning=${reasoning}`)
  if (typeof e.costUsd === 'number') parts.push(`cost=$${e.costUsd.toFixed(4)}`)
  if (typeof e.durationMs === 'number') parts.push(`duration=${e.durationMs}ms`)
  if (typeof e.numTurns === 'number') parts.push(`turns=${e.numTurns}`)
  if (typeof e.sessionId === 'string') parts.push(`session=${e.sessionId}`)
  parts.push(`total=${total}`)
  return renderKeyValues(`usage-${key}`, 'usage', parts, 'dim')
}

function renderStreamEvent(e: AgentEvent, i: number): React.ReactNode {
  switch (e.type) {
    case 'subagent_started': {
      const head = `${e.agent}${e.model ? ` · ${e.model}` : ''}`
      const body = [
        `cwd: ${e.cwd}`,
        ...(e.intent ? [`intent: ${e.intent}`] : []),
      ]
      return renderKeyValues(`subagent-${i}`, head, body, 'body')
    }
    case 'agent_init_started':
      return renderKeyValues(`init-start-${i}`, 'agent_init_started', ['waiting for adapter init'], 'dim')
    case 'agent_init_ok':
      return renderKeyValues(`init-ok-${i}`, 'agent_init_ok', ['adapter ready'], 'dim')
    case 'agent_init_failed':
      return renderKeyValues(`init-fail-${i}`, 'agent_init_failed', [e.reason ?? 'unknown error'], 'err')
    case 'thought':
      return renderKeyValues(`thought-${i}`, 'thinking', splitLines(e.text ?? ''), 'dim')
    case 'message': {
      const role = e.role ?? 'assistant'
      const label = `${role}${e.adapter ? ` · ${e.adapter}` : ''}${e.model ? ` · ${e.model}` : ''}`
      return renderKeyValues(`message-${i}`, label, splitLines(e.text ?? ''), 'body')
    }
    case 'tool_call':
      return renderToolCall(e, i)
    case 'tool_result':
      return renderToolResult(e, i)
    case 'usage':
      return renderUsage(e, i)
    case 'done':
      return renderKeyValues(`done-${i}`, 'done', [e.summary ?? 'finished'], 'body')
    case 'error':
      return renderKeyValues(`error-${i}`, 'error', [e.message ?? 'unknown error'], 'err')
    case 'user_prompt':
      return renderKeyValues(`user-${i}`, 'user', splitLines(e.text), 'dim')
    default:
      return renderKeyValues(`event-${i}`, 'event', ['unknown event'], 'dim')
  }
}

/**
 * Bounded inline live tail — last MAX_TAIL_ROWS events for the selected
 * subagent. No border, no flexGrow — fixed-row block above statusline.
 * Structurally cannot stretch into empty space (the bug class fixed).
 *
 * Events are rendered with themed colors per event type (§4 of spec) and
 * markdown styling for assistant messages (§5 of spec).
 */
export function LiveTail({ events, subagentId }: LiveTailProps): React.ReactNode {
  if (subagentId === null) {
    return (
      <box flexDirection="column">
        <text>no subagents active — dispatch one to view its tail</text>
      </box>
    )
  }
  const tail = events.slice(-MAX_TAIL_ROWS)
  return (
    <box flexDirection="column">
      {tail.length === 0 ? (
        <text fg={STREAM_DIM}>Waiting for agent events…</text>
      ) : tail.map((e, i) => renderStreamEvent(e, i))}
    </box>
  )
}
