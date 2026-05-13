import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Mode } from '../state/mode.js'
import { humanizeSeconds } from '../render/time.js'
import { theme } from './theme.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: string | null
  mode: Mode
  historyCount?: number
}

export function Statusline({
  rows,
  selected,
  daemonOk,
  activeAgent,
  mode,
  historyCount = 0,
}: StatuslineProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const totalWall = rows.reduce((sum, r) => sum + r.wallSec, 0)
  const daemonGlyph = daemonOk ? 'daemon✓' : 'daemon✗'
  const activeLabel = activeAgent ?? '(none)'

  return (
    <box flexDirection="column">
      <box flexDirection="row" width={width}>
        <text color={theme.fg}>{`cnk · ${rows.length} active`}</text>
        {historyCount > 0 && width >= 80 ? (
          <text color={theme.dim}>{` · ${historyCount} history`}</text>
        ) : null}
        <text color={theme.dim}>{` · Σ ${humanizeSeconds(totalWall)} wall`}</text>
        <text color={daemonOk ? theme.ok : theme.err}>{` · ${daemonGlyph}`}</text>
        <text color={theme.accent}>{` · [${mode}]`}</text>
        <text color={theme.fg}>{` · active=${activeLabel}`}</text>
      </box>
      {selected ? (
        <text>
          {selected.subagentId.slice(0, 4)} · {selected.adapter} ·{' '}
          {PHASE_GLYPH[selected.phase]} · {humanizeSeconds(selected.wallSec)}
        </text>
      ) : null}
    </box>
  )
}
