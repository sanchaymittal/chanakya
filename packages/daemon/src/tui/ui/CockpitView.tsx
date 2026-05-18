import React from 'react'
import { CockpitTable } from './CockpitTable.js'
import { LiveTail } from './LiveTail.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { AgentEvent } from '../render/types.js'

export interface CockpitViewProps {
  rows: SubRow[]
  selectedIdx: number
  events: AgentEvent[]
}

export function CockpitView({ rows, selectedIdx, events }: CockpitViewProps): React.ReactNode {
  const selected = rows[selectedIdx] ?? null
  return (
    <box flexDirection="column">
      <CockpitTable rows={rows} selectedIdx={selectedIdx} />
      <LiveTail events={events} subagentId={selected?.subagentId ?? null} />
    </box>
  )
}
