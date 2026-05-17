import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme } from './theme.js'
import type { PanelFocus } from './HintLine.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'
import { humanizeSeconds } from '../render/time.js'
import { fit, measurePaletteWidth } from './palette-utils.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedActiveId: string | null
  selectedHistoryId: string | null
  panelFocus?: PanelFocus | null
}

const MAX_VISIBLE = 6

function fmtAge(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86400)}d`
}

function dayLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const today = new Date(now)
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.floor((start - dayStart) / 86_400_000)
  if (diffDays === 0) return 'today'
  if (diffDays === 1) return 'yesterday'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function compact(text: string | undefined, fallback: string, width: number): string {
  const value = text && text.trim().length > 0 ? text.trim() : fallback
  if (value.length <= width) return value
  return value.slice(0, Math.max(0, width - 1)) + '…'
}

function computeWindowStart<T extends { subagentId: string }>(
  list: T[],
  selectedId: string | null,
  visible: number,
): number {
  if (!selectedId || list.length <= visible) return 0
  const idx = list.findIndex((x) => x.subagentId === selectedId)
  if (idx < 0) return 0
  const half = Math.floor(visible / 2)
  return Math.max(0, Math.min(list.length - visible, idx - half))
}

function activeStatus(row: SubRow): string {
  switch (row.phase) {
    case 'init': return 'Waiting'
    case 'tool':
    case 'thinking':
      return 'Running'
    default: return 'Running'
  }
}

function activeSummary(row: SubRow, selectedId: string | null, width: number): {
  line: string
  selected: boolean
  phaseText: string
} {
  const selected = row.subagentId === selectedId
  const marker = selected ? '●' : '○'
  const totalTokens = (row.tokensIn ?? 0) + (row.tokensOut ?? 0) + (row.tokensCached ?? 0)
  const tokenText = totalTokens > 0 ? `${(totalTokens / 1000).toFixed(1)}k` : ''
  const elapsed = humanizeSeconds(row.wallSec)
  const nameWidth = width >= 88 ? 16 : width >= 64 ? 14 : 12
  const name = compact(row.adapter, row.subagentId.slice(0, 8), nameWidth)
  const title = compact(row.intent, activeStatus(row), Math.max(8, width - name.length - elapsed.length - tokenText.length - 14))
  const line = [marker, name, title, activeStatus(row), elapsed, tokenText ? `${tokenText} tokens` : '']
    .filter(Boolean)
    .join('  ')
  return { line, selected, phaseText: row.phase }
}

function historySummary(row: HistoryRow, selectedId: string | null, width: number): {
  line: string
  selected: boolean
  phaseText: string
} {
  const selected = row.subagentId === selectedId
  const marker = selected ? '●' : '○'
  const ageMs = Date.now() - (row.lastEventTs ? Date.parse(row.lastEventTs) : row.startedAt)
  const age = `${fmtAge(Math.max(0, Math.floor(ageMs / 1000)))} ago`
  const nameWidth = width >= 88 ? 12 : 10
  const name = compact(row.adapter, 'unknown', nameWidth)
  const parent = row.parentContext?.sessionId
    ? ` parent:${row.parentContext.sessionId.slice(0, 8)}`
      : row.parentContext?.harness
        ? ` parent:${row.parentContext.harness}`
      : ''
  const title = compact(row.intent, row.phase, Math.max(8, width - name.length - row.phase.length - age.length - parent.length - 12))
  const line = [marker, name, row.phase, age, title, parent].filter(Boolean).join('  ')
  return { line, selected, phaseText: row.phase }
}

function collectPaletteLines(selector: PanelFocus, active: SubRow[], history: HistoryRow[], width: number): string[] {
  if (selector === 'active') {
    return active.map((row) => activeSummary(row, null, width).line)
  }
  return history.map((row) => historySummary(row, null, width).line)
}

function renderRows<T extends { subagentId: string }>(args: {
  list: T[]
  selectedId: string | null
  visible: number
  paletteWidth: number
  width: number
  emptyText: string
  renderLine: (row: T, selectedId: string | null, width: number) => {
    line: string
    selected: boolean
    phaseText: string
  }
}): React.ReactNode {
  const { list, selectedId, visible, paletteWidth, width, emptyText, renderLine } = args
  if (list.length === 0) {
    return <text fg={theme.dim}>{fit(emptyText, paletteWidth)}</text>
  }

  const start = computeWindowStart(list, selectedId, visible)
  const windowRows = list.slice(start, start + visible)
  const hidden = Math.max(0, list.length - windowRows.length)
  const nodes: React.ReactNode[] = []

  if (start > 0) nodes.push(<text key="more-top" fg={theme.dim}>{fit('⋮', paletteWidth)}</text>)
  for (const row of windowRows) {
    const rendered = renderLine(row, selectedId, width)
    const line = fit(rendered.line, paletteWidth)
    nodes.push(
      <box
        key={row.subagentId}
        flexDirection="row"
        width={paletteWidth}
        backgroundColor={rendered.selected ? theme.selection : theme.surfaceAlt}
      >
        <text fg={rendered.selected ? theme.fg : theme.dim}><strong>{line}</strong></text>
      </box>,
    )
  }
  if (hidden > 0) nodes.push(<text key="more" fg={theme.dim}>{fit(`… +${hidden} more`, paletteWidth)}</text>)
  return nodes
}

function renderHistoryRows(args: {
  list: HistoryRow[]
  selectedId: string | null
  visible: number
  paletteWidth: number
  width: number
}): React.ReactNode {
  const { list, selectedId, visible, paletteWidth, width } = args
  if (list.length === 0) return <text fg={theme.dim}>{fit('(no history)', paletteWidth)}</text>

  const start = computeWindowStart(list, selectedId, visible)
  const windowRows = list.slice(start, start + visible)
  const hidden = Math.max(0, list.length - windowRows.length)
  let lastDay: string | null = null
  const rendered: React.ReactNode[] = []
  if (start > 0) rendered.push(<text key="more-top" fg={theme.dim}>{fit('⋮', paletteWidth)}</text>)
  for (const row of windowRows) {
    const label = dayLabel(row.lastEventTs ? Date.parse(row.lastEventTs) : row.startedAt)
    if (label !== lastDay) {
      rendered.push(<text key={`day-${label}-${row.subagentId}`} fg={theme.dim}>{fit(label, paletteWidth)}</text>)
      lastDay = label
    }
    const line = historySummary(row, selectedId, width)
    const fitted = fit(line.line, paletteWidth)
    rendered.push(
      <box
        key={row.subagentId}
        flexDirection="row"
        width={paletteWidth}
        backgroundColor={line.selected ? theme.selection : theme.surfaceAlt}
      >
        <text fg={line.selected ? theme.fg : theme.dim}><strong>{fitted}</strong></text>
      </box>,
    )
  }
  if (hidden > 0) rendered.push(<text key="more" fg={theme.dim}>{fit(`… +${hidden} more`, paletteWidth)}</text>)
  return rendered
}

export function ActiveHistoryPanel({
  active,
  history,
  selectedActiveId,
  selectedHistoryId,
  panelFocus = null,
}: ActiveHistoryPanelProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const selector = panelFocus ?? 'active'
  const rows = selector === 'active' ? active : history
  const selectedId = selector === 'active' ? selectedActiveId : selectedHistoryId
  const header = selector === 'history' ? 'HISTORY' : 'ACTIVE'
  const paletteWidth = measurePaletteWidth(
    [header, ...collectPaletteLines(selector, active, history, width)],
    24,
    Math.max(24, Math.min(68, width)),
  )

  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column" width={paletteWidth} backgroundColor={theme.surface}>
        <text fg={theme.dim}>{fit('── no subagents — dispatch one to begin ──', paletteWidth)}</text>
      </box>
    )
  }

  return (
    <box flexDirection="column" width={paletteWidth} backgroundColor={theme.surface}>
      <text fg={theme.fg}><strong>{header}</strong></text>
      {selector === 'active' ? renderRows({
        list: rows as SubRow[],
        selectedId,
        visible: MAX_VISIBLE,
        paletteWidth,
        width,
        emptyText: '(none running)',
        renderLine: activeSummary,
      }) : null}
      {selector === 'history' ? renderHistoryRows({
        list: rows as HistoryRow[],
        selectedId,
        visible: MAX_VISIBLE,
        paletteWidth,
        width,
      }) : null}
    </box>
  )
}
