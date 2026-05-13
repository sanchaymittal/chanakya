import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Mode } from '../state/mode.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: string | null
  mode: Mode
}

export function Statusline({
  rows,
  selected,
  daemonOk,
  activeAgent,
  mode,
}: StatuslineProps): React.ReactNode {
  const totalWall = rows.reduce((sum, r) => sum + r.wallSec, 0)
  const daemonGlyph = daemonOk ? 'daemon✓' : 'daemon✗'
  const activeLabel = activeAgent ?? '(none)'

  const aggregate = `cnk · ${rows.length} active · Σ ${humanizeSeconds(totalWall)} wall · ${daemonGlyph} · [${mode}] · active=${activeLabel}`

  return (
    <box flexDirection="column">
      <text>{aggregate}</text>
      {selected ? (
        <text>
          {selected.subagentId.slice(0, 4)} · {selected.adapter} ·{' '}
          {PHASE_GLYPH[selected.phase]} · {humanizeSeconds(selected.wallSec)}
        </text>
      ) : null}
    </box>
  )
}
