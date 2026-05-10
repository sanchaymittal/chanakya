import React from 'react'
import { Box, Text } from 'ink'
import type { SubRow } from '../hooks/useSubagents.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface SidebarProps {
  rows: SubRow[]
  selectedId: string | null
}

export function Sidebar({ rows, selectedId }: SidebarProps): React.ReactElement {
  if (rows.length === 0) {
    return (
      <Box flexDirection="column" width={32} borderStyle="single">
        <Text dimColor>no active subagents</Text>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" width={32} borderStyle="single">
      <Text bold>active ({rows.length})</Text>
      {rows.map((r) => {
        const sel = r.subagentId === selectedId
        const cursor = sel ? '►' : ' '
        const short = r.subagentId.slice(0, 4)
        const glyph = PHASE_GLYPH[r.phase]
        return (
          <Text key={r.subagentId} inverse={sel}>
            {cursor} {short} {r.adapter.slice(0, 10).padEnd(10)} {glyph} {humanizeSeconds(r.wallSec).padStart(4)}
          </Text>
        )
      })}
    </Box>
  )
}
