import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme, phaseColor } from './theme.js'
import type { PanelFocus } from './HintLine.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  panelFocus?: PanelFocus | null  // which panel header is highlighted; null = neither
}

const MAX_ACTIVE_VISIBLE = 5
const MAX_HISTORY_VISIBLE = 5

function fmtAge(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86400)}d`
}

function fmt(s: string, w: number): string {
  if (s.length > w) return s.slice(0, w - 1) + '…'
  return s.padEnd(w)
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

export function ActiveHistoryPanel({
  active,
  history,
  selectedId,
  panelFocus = null,
}: ActiveHistoryPanelProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const showIntent = width >= 100

  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text color={theme.dim}>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }

  const activeStart = computeWindowStart(active, selectedId, MAX_ACTIVE_VISIBLE)
  const activeWindow = active.slice(activeStart, activeStart + MAX_ACTIVE_VISIBLE)
  const histStart = computeWindowStart(history, selectedId, MAX_HISTORY_VISIBLE)
  const histWindow = history.slice(histStart, histStart + MAX_HISTORY_VISIBLE)

  const activeHeaderColor = panelFocus === 'active' ? theme.accent : theme.dim
  const histHeaderColor = panelFocus === 'history' ? theme.accent : theme.dim

  return (
    <box flexDirection="column">
      <text color={activeHeaderColor}>{`── ACTIVE (${active.length}) ${'─'.repeat(40)}`}</text>
      {active.length === 0 ? (
        <text color={theme.dim}>  (none running)</text>
      ) : (
        activeWindow.map((r) => {
          const isSel = r.subagentId === selectedId
          const marker = isSel ? '▸' : ' '
          return (
            <box key={r.subagentId} flexDirection="row">
              <text color={isSel ? theme.accent : theme.fg}>{`${marker} `}</text>
              <text color={theme.fg}>{`${fmt(r.adapter, 14)}  `}</text>
              <text color={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>
              {showIntent ? <text color={theme.fg}>{`  ${fmt(r.intent ?? '?', 30)}`}</text> : null}
              <text color={theme.dim}>{`  ${r.wallSec}s`}</text>
            </box>
          )
        })
      )}
      <text color={histHeaderColor}>{`── HISTORY (${history.length}) ${'─'.repeat(40)}`}</text>
      {history.length === 0 ? (
        <text color={theme.dim}>  (no finished subagents)</text>
      ) : (
        histWindow.map((r) => {
          const isSel = r.subagentId === selectedId
          const marker = isSel ? '▸' : ' '
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.max(0, Math.floor(ageMs / 1000)))
          return (
            <box key={r.subagentId} flexDirection="row">
              <text color={isSel ? theme.accent : theme.fg}>{`${marker} `}</text>
              <text color={theme.fg}>{`${fmt(r.adapter, 14)}  `}</text>
              <text color={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>
              {showIntent ? <text color={theme.fg}>{`  ${fmt(r.intent ?? '?', 30)}`}</text> : null}
              <text color={theme.dim}>{`  ${age} ago`}</text>
            </box>
          )
        })
      )}
    </box>
  )
}
