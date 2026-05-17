import React from 'react'
import { theme } from './theme.js'
import type { AgentEvent } from '../render/types.js'

export interface ToolCallGroupProps {
  events: AgentEvent[]
}

interface Group {
  callId: string
  name: string
  isSkill: boolean
  hasResult: boolean
}

function buildGroups(events: AgentEvent[]): Group[] {
  const byId = new Map<string, Group>()
  const order: string[] = []
  for (const e of events) {
    if (e.type === 'tool_call') {
      const name = e.name ?? '?'
      if (!byId.has(e.callId)) {
        byId.set(e.callId, { callId: e.callId, name, isSkill: name === 'Skill', hasResult: false })
        order.push(e.callId)
      }
    } else if (e.type === 'tool_result') {
      const g = byId.get(e.callId)
      if (g) g.hasResult = true
    }
  }
  return order.map((id) => byId.get(id)!).filter((g) => g !== undefined)
}

export function ToolCallGroup({ events }: ToolCallGroupProps): React.ReactNode {
  const groups = buildGroups(events)
  if (groups.length === 0) return null
  return (
    <box flexDirection="column">
      {groups.map((g) => (
        <box key={g.callId} flexDirection="column">
          <text fg={g.isSkill ? theme.ok : theme.info}>{`● ${g.name}${g.isSkill ? '' : `(${g.callId.slice(0, 6)})`}`}</text>
          {g.hasResult ? (
            <text fg={theme.dim}>{`  └ ${g.isSkill ? 'Successfully loaded skill' : 'result'}`}</text>
          ) : null}
        </box>
      ))}
    </box>
  )
}
