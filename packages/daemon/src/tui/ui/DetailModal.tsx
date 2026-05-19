import React from 'react'
import { theme } from './theme.js'
import { readTranscript, type TranscriptRow } from '../../transcript.js'

export interface DetailModalProps {
  subagentId: string
  scrollOffset: number  // managed by parent; advanced via j/k/g/G
}

function labelFor(row: TranscriptRow): string {
  if (row.kind === 'metadata') return 'meta'
  if (row.kind === 'terminal') return row.eventType
  if (row.kind === 'tool') return row.eventType
  return row.kind
}

function summarize(row: TranscriptRow): string {
  if (row.kind === 'tool') return `${row.eventType} ${row.text}`.slice(0, 400)
  return `[${labelFor(row)}] ${row.text}`.slice(0, 400)
}

export function DetailModal({ subagentId, scrollOffset }: DetailModalProps): React.ReactNode {
  const transcript = readTranscript(subagentId)
  const started = transcript.rows.find((row) => row.eventType === 'subagent_started')
  const startedData = started?.data ?? {}
  const headerIntent = typeof startedData.intent === 'string' ? startedData.intent : '(no intent)'
  const headerCwd = typeof startedData.cwd === 'string' ? startedData.cwd : '?'
  const headerAgent = typeof startedData.agent === 'string' ? startedData.agent : '?'

  const bodyRows = transcript.rows.slice(scrollOffset)

  return (
    <box flexDirection="column" border={true} borderStyle="single">
      <text fg={theme.accent}>{`subagent ${subagentId} · ${headerAgent}`}</text>
      <text fg={theme.fg}>{`intent: ${headerIntent}`}</text>
      <text fg={theme.dim}>{`cwd: ${headerCwd}`}</text>
      <text fg={theme.dim}>{'─'.repeat(40)}</text>
      {bodyRows.map((row, i) => (
        <text key={i} fg={theme.fg}>{summarize(row)}</text>
      ))}
      <text fg={theme.dim}>{'↑↓ / j k scroll · g/G top/bottom · Esc close'}</text>
    </box>
  )
}
