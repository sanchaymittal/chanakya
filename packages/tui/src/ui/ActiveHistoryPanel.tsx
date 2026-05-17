import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme, phaseColor } from './theme.js'
import type { PanelFocus } from './HintLine.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'
import { humanizeSeconds } from '../render/time.js'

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

function fit(text: string, width: number): string {
  if (width <= 0) return ''
  if (text.length > width) return text.slice(0, Math.max(0, width - 1)) + '…'
  return text.padEnd(width)
}

function trimFit(text: string, width: number): string {
  if (width <= 0) return ''
  if (text.length > width) return text.slice(0, Math.max(0, width - 1)) + '…'
  return text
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

function joinAligned(left: string, right: string, width: number): string {
  const availableLeft = Math.max(1, width - right.length - 2)
  const compactLeft = trimFit(left, availableLeft)
  const gap = Math.max(1, width - compactLeft.length - right.length)
  return fit(`${compactLeft}${' '.repeat(gap)}${right}`, width)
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

function activeLine(row: SubRow, selectedId: string | null, width: number): {
  line: string
  markerColor: string | undefined
  phaseText: string
} {
  const isSel = row.subagentId === selectedId
  const marker = isSel ? '●' : '○'
  const totalTokens = (row.tokensIn ?? 0) + (row.tokensOut ?? 0) + (row.tokensCached ?? 0)
  const tokenText = totalTokens > 0 ? `${(totalTokens / 1000).toFixed(1)}k tokens` : ''
  const elapsed = humanizeSeconds(row.wallSec)
  const right = [elapsed, tokenText].filter(Boolean).join('   ')
  const nameWidth = width >= 88 ? 18 : width >= 64 ? 16 : 12
  const name = compact(row.adapter, row.subagentId.slice(0, 8), nameWidth)
  const titleWidth = Math.max(10, width - nameWidth - right.length - 18)
  const title = compact(row.intent, activeStatus(row), titleWidth)
  const left = `${marker} ${name.padEnd(nameWidth)} ${title.padEnd(titleWidth)} ${activeStatus(row)}`
  return {
    line: joinAligned(left, right, width),
    markerColor: isSel ? theme.accent : theme.dim,
    phaseText: row.phase,
  }
}

function historyLine(row: HistoryRow, selectedId: string | null, width: number): {
  line: string
  markerColor: string | undefined
  phaseText: string
} {
  const isSel = row.subagentId === selectedId
  const marker = isSel ? '●' : '○'
  const ageMs = Date.now() - (row.lastEventTs ? Date.parse(row.lastEventTs) : row.startedAt)
  const age = `${fmtAge(Math.max(0, Math.floor(ageMs / 1000)))} ago`
  const nameWidth = width >= 88 ? 12 : 10
  const name = compact(row.adapter, 'unknown', nameWidth)
  const parent = row.parentContext?.sessionId
    ? ` parent:${row.parentContext.sessionId.slice(0, 8)}`
    : row.parentContext?.harness
      ? ` parent:${row.parentContext.harness}`
      : ''
  const titleWidth = Math.max(6, width - nameWidth - row.phase.length - age.length - parent.length - 9)
  const title = compact(row.intent, '?', titleWidth)
  return {
    line: fit(`${marker} ${name.padEnd(nameWidth)} ${row.phase} ${age} ${title}${parent}`, width),
    markerColor: isSel ? theme.accent : theme.dim,
    phaseText: row.phase,
  }
}

function renderColumnRows<T extends { subagentId: string }>(args: {
  list: T[]
  selectedId: string | null
  visible: number
  width: number
  emptyText: string
  renderLine: (row: T, selectedId: string | null, width: number) => {
    line: string
    markerColor: string | undefined
    phaseText: string
  }
}): React.ReactNode {
  const { list, selectedId, visible, width, emptyText, renderLine } = args
  if (list.length === 0) {
    return <text fg={theme.dim}>{fit(emptyText, width)}</text>
  }

  const start = computeWindowStart(list, selectedId, visible)
  const windowRows = list.slice(start, start + visible)
  const hidden = Math.max(0, list.length - windowRows.length)
  return [
    ...windowRows.map((row) => {
      const rendered = renderLine(row, selectedId, width)
      return (
        <box key={row.subagentId} flexDirection="row">
          <text fg={rendered.markerColor}>{rendered.line.slice(0, 2)}</text>
          <text fg={phaseColor(rendered.phaseText) ?? theme.fg}>{rendered.line.slice(2)}</text>
        </box>
      )
    }),
    hidden > 0 ? (
      <text key="more" fg={theme.dim}>{fit(`… +${hidden} more`, width)}</text>
    ) : null,
  ]
}

function renderHistoryRows(args: {
  list: HistoryRow[]
  selectedId: string | null
  visible: number
  width: number
}): React.ReactNode {
  const { list, selectedId, visible, width } = args
  if (list.length === 0) return <text fg={theme.dim}>{fit('(no history)', width)}</text>

  const start = computeWindowStart(list, selectedId, visible)
  const windowRows = list.slice(start, start + visible)
  const hidden = Math.max(0, list.length - windowRows.length)
  let lastDay: string | null = null
  const rendered: React.ReactNode[] = []
  for (const row of windowRows) {
    const label = dayLabel(row.lastEventTs ? Date.parse(row.lastEventTs) : row.startedAt)
    if (label !== lastDay) {
      rendered.push(<text key={`day-${label}-${row.subagentId}`} fg={theme.dim}>{fit(label, width)}</text>)
      lastDay = label
    }
    const line = historyLine(row, selectedId, width)
    rendered.push(
      <box key={row.subagentId} flexDirection="row">
        <text fg={line.markerColor}>{line.line.slice(0, 2)}</text>
        <text fg={phaseColor(line.phaseText) ?? theme.fg}>{line.line.slice(2)}</text>
      </box>,
    )
  }
  if (hidden > 0) rendered.push(<text key="more" fg={theme.dim}>{fit(`… +${hidden} more`, width)}</text>)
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
  const headerColor = selector === 'history' ? theme.accent : theme.dim
  const header = selector === 'history' ? 'HISTORY' : null
  const panelWidth = Math.max(20, width)

  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text fg={theme.dim}>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }

  return (
    <box flexDirection="column" width={panelWidth}>
      {header ? <text fg={headerColor}>{header}</text> : null}
      {selector === 'active' ? renderColumnRows({
          list: rows as SubRow[],
          selectedId,
          visible: MAX_VISIBLE,
          width: panelWidth,
          emptyText: '(none running)',
          renderLine: activeLine,
        }) : null}
      {selector === 'history'
        ? renderHistoryRows({
          list: rows as HistoryRow[],
          selectedId,
          visible: MAX_VISIBLE,
          width: panelWidth,
        })
        : null}
    </box>
  )
}
