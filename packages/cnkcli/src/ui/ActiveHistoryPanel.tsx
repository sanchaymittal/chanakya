import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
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
}: ActiveHistoryPanelProps): React.ReactNode {
  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }

  const activeStart = computeWindowStart(active, selectedId, MAX_ACTIVE_VISIBLE)
  const activeWindow = active.slice(activeStart, activeStart + MAX_ACTIVE_VISIBLE)
  const histStart = computeWindowStart(history, selectedId, MAX_HISTORY_VISIBLE)
  const histWindow = history.slice(histStart, histStart + MAX_HISTORY_VISIBLE)

  return (
    <box flexDirection="column">
      <text>{`── ACTIVE (${active.length}) ${'─'.repeat(40)}`}</text>
      {active.length === 0 ? (
        <text>  (none running)</text>
      ) : (
        activeWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          return (
            <text key={r.subagentId}>
              {`${marker} ${fmt(r.adapter, 14)}  ${fmt(r.phase, 10)}  ${r.wallSec}s`}
            </text>
          )
        })
      )}
      <text>{`── HISTORY (${history.length}) ${'─'.repeat(40)}`}</text>
      {history.length === 0 ? (
        <text>  (no finished subagents)</text>
      ) : (
        histWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.max(0, Math.floor(ageMs / 1000)))
          return (
            <text key={r.subagentId}>
              {`${marker} ${fmt(r.adapter, 14)}  ${fmt(r.phase, 10)}  ${age} ago`}
            </text>
          )
        })
      )}
    </box>
  )
}
