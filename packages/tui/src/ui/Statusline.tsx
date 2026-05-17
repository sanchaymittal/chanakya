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
  return `Usage: ${(total / 1000).toFixed(1)}k tok`
}

function segmentLength(text: string): number {
  return text.length
}

function visibleSegments(
  base: string[],
  optional: string[],
  width: number,
): string[] {
  const out = [...base]
  let total = out.reduce((sum, seg, index) => sum + segmentLength(seg) + (index > 0 ? 3 : 0), 0)
  for (const seg of optional) {
    const next = total + 3 + segmentLength(seg)
    if (next > width) break
    out.push(seg)
    total = next
  }
  return out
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
  const repo = basename(collapseHome(process.cwd())) || collapseHome(process.cwd())
  const branchLabel = branch ?? '?'
  const task = selected?.intent ? fit(selected.intent, 48) : null
  const usage = tokenSegment(selected)
  const baseSegments = [
    `→ ${repo} git:(${branchLabel})`,
    adapterModel,
    `daemon${daemonGlyph}`,
    `uptime ${humanizeSeconds(uptimeSec)}`,
    `[${modeLabel ?? mode}]`,
  ]
  const optionalSegments = [
    task,
    usage,
    `${rows.length} active`,
    `${historyCount} history`,
    viewingLabel,
  ].filter((segment): segment is string => segment !== null)
  const segments = visibleSegments(baseSegments, optionalSegments, width)

  return (
    <box flexDirection="row" width={width}>
      {segments.map((segment, index) => {
        const isDaemon = segment.startsWith('daemon')
        const fg = isDaemon ? (daemonOk ? theme.ok : theme.err) : index === 1 ? theme.fg : theme.dim
        return (
          <React.Fragment key={`${segment}-${index}`}>
            {index > 0 ? <text fg={theme.dim}>{' | '}</text> : null}
            <text fg={fg}>{segment}</text>
          </React.Fragment>
        )
      })}
    </box>
  )
}
