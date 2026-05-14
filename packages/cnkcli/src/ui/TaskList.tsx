import React from 'react'
import { theme } from './theme.js'
import type { Phase } from '../render/types.js'

const PHASES = ['init', 'tool', 'message', 'done'] as const

export interface TaskListProps {
  phase: Phase | 'done' | 'error'
}

function phaseToIdx(p: TaskListProps['phase']): number {
  if (p === 'init') return 0
  if (p === 'tool' || p === 'thinking') return 1
  if (p === 'done') return 3
  return -1
}

export function TaskList({ phase }: TaskListProps): React.ReactNode {
  const idx = phaseToIdx(phase)
  return (
    <box flexDirection="column">
      {PHASES.map((p, i) => {
        let marker: string
        let fg: string | undefined
        if (i < idx) { marker = '✓'; fg = theme.ok }
        else if (i === idx) { marker = '■'; fg = theme.accent }
        else { marker = '□'; fg = theme.dim }
        return <text key={p} fg={fg}>{`${marker} ${p}`}</text>
      })}
    </box>
  )
}
