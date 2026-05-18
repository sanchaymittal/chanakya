import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'

export interface CockpitTableProps {
  rows: SubRow[]
  selectedIdx: number
}

function fmt(s: string, w: number): string {
  if (s.length > w) return s.slice(0, w - 1) + '…'
  return s.padEnd(w)
}

export function CockpitTable({ rows, selectedIdx }: CockpitTableProps): React.ReactNode {
  if (rows.length === 0) {
    return (
      <box flexDirection="column">
        <text>no subagents — Tab to pick agent, type intent, Enter to dispatch</text>
      </box>
    )
  }
  return (
    <box flexDirection="column">
      <text>{`  ${fmt('ADAPTER', 14)} ${fmt('WALL', 6)} ${fmt('AGE', 6)} ${fmt('STATUS', 10)}`}</text>
      {rows.map((r, i) => {
        const marker = i === selectedIdx ? '▸' : ' '
        const wall = `${r.wallSec}s`
        const age = `${r.ageSec}s`
        const status = String(r.phase)
        return (
          <text key={r.subagentId}>
            {`${marker} ${fmt(String(r.adapter), 14)} ${fmt(wall, 6)} ${fmt(age, 6)} ${fmt(status, 10)}`}
          </text>
        )
      })}
    </box>
  )
}
