import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { basename } from 'node:path'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Mode } from '../state/mode.js'
import { humanizeSeconds } from '../render/time.js'
import { theme } from './theme.js'

export interface SelectedSummary {
  subagentId: string
  adapter: string
  model?: string
  wallSec: number
  phase?: string
  intent?: string
  tokensIn?: number
  tokensOut?: number
  tokensCached?: number
}

export interface StatuslineProps {
  rows: SubRow[]
  selected: SelectedSummary | null
  daemonOk: boolean
  activeAgent: string | null
  activeModel?: string | null
  mode: Mode
  modeLabel?: string
  viewingLabel?: string | null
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

function fit(text: string, width: number): string {
  if (width <= 0) return ''
  if (text.length > width) return text.slice(0, Math.max(0, width - 1)) + '…'
  return text
}

function tokenSegment(selected: SelectedSummary | null): string | null {
  if (!selected) return null
  const total = (selected.tokensIn ?? 0) + (selected.tokensOut ?? 0) + (selected.tokensCached ?? 0)
  if (total <= 0) return null
  return `Usage: ${(total / 1000).toFixed(1)}k`
}

export function Statusline({
  rows,
  selected,
  daemonOk,
  activeAgent,
  activeModel = null,
  mode,
  modeLabel,
  viewingLabel = null,
  historyCount = 0,
  bunVersion = 'unknown',
  branch = null,
  uptimeSec = 0,
}: StatuslineProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const daemonGlyph = daemonOk ? '✓' : '✗'
  const adapter = selected?.adapter ?? activeAgent ?? 'no adapter'
  const model = selected?.model ?? (selected ? selected.adapter === activeAgent ? activeModel : null : activeModel)
  const adapterModel = model ? `${adapter}:${model}` : adapter
  const phase = selected?.phase ? `phase:${selected.phase}` : null
  const repo = basename(collapseHome(process.cwd())) || collapseHome(process.cwd())
  const branchLabel = branch ?? '?'
  const task = selected?.intent ? fit(selected.intent, 48) : null
  const usage = tokenSegment(selected)
  const segments = [
    `→ ${repo} git:(${branchLabel})`,
    adapterModel,
    phase,
    `daemon${daemonGlyph}`,
    `uptime ${humanizeSeconds(uptimeSec)}`,
    `[${modeLabel ?? mode}]`,
  ]

  segments.push(`${rows.length} active`)
  if (usage) segments.push(usage)
  if (task && !viewingLabel) segments.push(task)
  if (!task && !viewingLabel) segments.push(`${historyCount} history`)
  if (viewingLabel) segments.push(viewingLabel)
  const line = fit(segments.filter((segment): segment is string => segment !== null).join(' | '), width)

  return (
    <box flexDirection="row" width={width}>
      <text fg={daemonOk ? theme.fg : theme.err}>{line}</text>
    </box>
  )
}
