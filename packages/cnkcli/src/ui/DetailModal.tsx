import React from 'react'
import { theme } from './theme.js'
import { tailEvents } from '../render/phase.js'
import type { AgentEvent } from '../render/types.js'

export interface DetailModalProps {
  subagentId: string
  scrollOffset: number  // managed by parent; advanced via j/k/g/G
}

const MAX_BYTES_READ = 1_048_576  // 1 MB tail window for modal

function summarize(e: AgentEvent): string {
  const a = e as {
    type: string
    agent?: string
    cwd?: string
    intent?: string
    text?: string
    name?: string
    callId?: string
    summary?: string
    message?: string
    reason?: string
  }
  switch (a.type) {
    case 'subagent_started':
      return `subagent_started agent=${a.agent} cwd=${a.cwd}` + (a.intent ? ` intent=${a.intent}` : '')
    case 'thought': return `thought: ${(a.text ?? '').slice(0, 200)}`
    case 'message': return `message: ${(a.text ?? '').slice(0, 200)}`
    case 'tool_call': return `tool_call ${a.name ?? '?'} (${a.callId})`
    case 'tool_result': return `tool_result (${a.callId})`
    case 'agent_init_started': return 'agent_init_started'
    case 'agent_init_ok': return 'agent_init_ok'
    case 'agent_init_failed': return `agent_init_failed: ${a.reason ?? ''}`
    case 'usage': return 'usage'
    case 'done': return `done: ${a.summary ?? ''}`.slice(0, 200)
    case 'error': return `error: ${a.message ?? ''}`.slice(0, 200)
    default: return JSON.stringify(e).slice(0, 200)
  }
}

export function DetailModal({ subagentId, scrollOffset }: DetailModalProps): React.ReactNode {
  const events = tailEvents(subagentId, MAX_BYTES_READ)
  const started = events.find((e) => e.type === 'subagent_started') as
    | { agent?: string; cwd?: string; intent?: string }
    | undefined
  const headerIntent = started?.intent ?? '(no intent)'
  const headerCwd = started?.cwd ?? '?'
  const headerAgent = started?.agent ?? '?'

  const bodyEvents = events.slice(scrollOffset)

  return (
    <box flexDirection="column" border={true} borderStyle="single">
      <text color={theme.accent}>{`subagent ${subagentId} · ${headerAgent}`}</text>
      <text color={theme.fg}>{`intent: ${headerIntent}`}</text>
      <text color={theme.dim}>{`cwd: ${headerCwd}`}</text>
      <text color={theme.dim}>{'─'.repeat(40)}</text>
      {bodyEvents.map((e, i) => (
        <text key={i} color={theme.fg}>{summarize(e)}</text>
      ))}
      <text color={theme.dim}>{'↑↓ / j k scroll · g/G top/bottom · Esc close'}</text>
    </box>
  )
}
