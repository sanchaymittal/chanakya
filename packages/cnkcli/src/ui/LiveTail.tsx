import React from 'react'
import type { AgentEvent } from '../render/types.js'

export const MAX_TAIL_ROWS = 10

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

function summarize(e: AgentEvent): string {
  switch (e.type) {
    case 'subagent_started':
      return `subagent_started agent=${e.agent} cwd=${e.cwd}`
    case 'thought':
      return `thought: ${(e.text ?? '').slice(0, 200)}`
    case 'message':
      return `message: ${(e.text ?? '').slice(0, 200)}`
    case 'tool_call':
      return `tool_call ${e.name ?? '?'} (${e.callId})`
    case 'tool_result':
      return `tool_result (${e.callId})`
    case 'agent_init_started':
      return 'agent_init_started'
    case 'agent_init_ok':
      return 'agent_init_ok'
    case 'agent_init_failed':
      return `agent_init_failed: ${e.reason ?? ''}`
    case 'usage':
      return 'usage'
    case 'done':
      return `done: ${e.summary ?? ''}`.slice(0, 200)
    case 'error':
      return `error: ${e.message ?? ''}`.slice(0, 200)
    default:
      return JSON.stringify(e).slice(0, 200)
  }
}

/**
 * Bounded inline live tail — last MAX_TAIL_ROWS events for the selected
 * subagent. No border, no flexGrow — fixed-row block above statusline.
 * Structurally cannot stretch into empty space (the bug class fixed).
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
      {tail.map((e, i) => (
        <text key={i}>{summarize(e)}</text>
      ))}
    </box>
  )
}
