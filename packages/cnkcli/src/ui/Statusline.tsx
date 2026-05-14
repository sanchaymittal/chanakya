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
  bunVersion?: string
  branch?: string | null
  uptimeSec?: number
}

function collapseHome(p: string): string {
  const home = process.env.HOME
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function Statusline({
  rows,
  selected,
  daemonOk,
  activeAgent,
  mode,
  historyCount = 0,
  bunVersion = 'unknown',
  branch = null,
  uptimeSec = 0,
}: StatuslineProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const totalWall = rows.reduce((sum, r) => sum + r.wallSec, 0)
  const daemonGlyph = daemonOk ? '✓' : '✗'
  const activeLabel = activeAgent ?? '∅'
  const intent = selected?.intent ?? '∅'
  const adapter = selected?.adapter ?? '∅'
  const cwd = collapseHome(process.cwd())
  const branchLabel = branch ?? '?'

  return (
    <box flexDirection="column">
      <box flexDirection="row" width={width}>
        <text fg={theme.accent}>{`→ ${cwd}`}</text>
        <text fg={theme.dim}>{` git:(${branchLabel})`}</text>
        <text fg={theme.dim}>{` | bun ${bunVersion} · `}</text>
        <text fg={theme.fg}>{activeLabel}</text>
        <text fg={theme.dim}>{` | ${intent} | ${adapter} | daemon`}</text>
        <text fg={daemonOk ? theme.ok : theme.err}>{daemonGlyph}</text>
        <text fg={theme.dim}>{` · uptime ${uptimeSec}s`}</text>
      </box>
      <box flexDirection="row" width={width}>
        <text fg={daemonOk ? theme.ok : theme.err}>{`daemon ${daemonGlyph}`}</text>
        <text fg={theme.fg}>{` · ${rows.length} active`}</text>
        {historyCount > 0 && width >= 80 ? <text fg={theme.dim}>{` · ${historyCount} history`}</text> : null}
        <text fg={theme.dim}>{` · Σ ${humanizeSeconds(totalWall)}`}</text>
        <text fg={theme.accent}>{` · [${mode}]`}</text>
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
