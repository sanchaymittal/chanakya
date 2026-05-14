import React from 'react'
import { theme } from './theme.js'

export interface AgentChipProps {
  activeAgent: string | null
}

export function AgentChip({ activeAgent }: AgentChipProps): React.ReactNode {
  if (activeAgent === null) return null
  return (
    <box flexDirection="row">
      <text fg={theme.accent}>{`@${activeAgent}`}</text>
    </box>
  )
}
