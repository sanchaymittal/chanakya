import React from 'react'
import { Box, Text } from 'ink'
import type { SubRow } from '../hooks/useSubagents.js'
import type { AdapterName } from '../daemon/adapters.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: AdapterName | null
}

export function Statusline({ rows, selected, daemonOk, activeAgent }: StatuslineProps): React.ReactElement {
  if (!daemonOk) {
    return (
      <Box>
        <Text color="red">daemon DOWN — reconnecting…</Text>
      </Box>
    )
  }
  const totalWall = rows.reduce((acc, r) => acc + r.wallSec, 0)
  const aggregate = `cnk · ${rows.length} active · Σ ${humanizeSeconds(totalWall)} wall · daemon✓ · active=${activeAgent ?? '(none)'}`
  const detail = selected
    ? `${selected.subagentId.slice(0, 4)} · ${selected.adapter} · ${PHASE_GLYPH[selected.phase]} · ${humanizeSeconds(selected.wallSec)}`
    : ''
  return (
    <Box flexDirection="column">
      <Text>{aggregate}</Text>
      {detail ? <Text dimColor>{detail}</Text> : null}
    </Box>
  )
}
