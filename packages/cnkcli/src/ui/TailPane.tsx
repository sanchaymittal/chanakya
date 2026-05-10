import React from 'react'
import { Box, Text } from 'ink'
import type { AgentEvent } from '../render/types.js'

export interface TailPaneProps {
  events: AgentEvent[]
  subagentId: string | null
}

function summarize(e: AgentEvent): string {
  switch (e.type) {
    case 'subagent_started': return `subagent_started agent=${e.agent} cwd=${e.cwd}`
    case 'thought':          return `thought: ${(e.text ?? '').slice(0, 200)}`
    case 'message':          return `message: ${(e.text ?? '').slice(0, 200)}`
    case 'tool_call':        return `tool_call ${e.name ?? '?'} (${e.callId})`
    case 'tool_result':      return `tool_result (${e.callId})`
    case 'agent_init_started': return 'agent_init_started'
    case 'agent_init_ok':      return 'agent_init_ok'
    case 'agent_init_failed':  return `agent_init_failed: ${e.reason ?? ''}`
    case 'usage':            return 'usage'
    case 'done':             return `done: ${e.summary ?? ''}`.slice(0, 200)
    case 'error':            return `error: ${e.message ?? ''}`.slice(0, 200)
    default:                 return JSON.stringify(e).slice(0, 200)
  }
}

export function TailPane({ events, subagentId }: TailPaneProps): React.ReactElement {
  return (
    <Box flexDirection="column" borderStyle="single" flexGrow={1}>
      {subagentId === null ? (
        <Text dimColor>select a subagent (j/k) to view tail</Text>
      ) : (
        events.map((e, i) => <Text key={i}>{summarize(e)}</Text>)
      )}
    </Box>
  )
}
