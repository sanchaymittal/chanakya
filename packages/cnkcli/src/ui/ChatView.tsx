import React from 'react'
import { LiveTail } from './LiveTail.js'
import type { AgentEvent } from '../render/types.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
}

/**
 * ChatView is a thin wrapper over LiveTail that establishes the Chat mode
 * rendering boundary. It passes events and subagentId directly to LiveTail.
 *
 * Task 5: pure wrapper with no scrollback or filtering.
 * Task 8 will enhance this with ScrollbackEmitter integration.
 */
export function ChatView({ events, subagentId }: ChatViewProps): React.ReactNode {
  return <LiveTail events={events} subagentId={subagentId} />
}
