import React from 'react'
import type { AgentEvent } from '../render/types.js'
import { normalizeStreamEvents, type NormalizedEventBlock } from '../render/event-model.js'
import { theme } from './theme.js'

export const MAX_TAIL_ROWS = 10

const STREAM_TEXT = '#ffffff'
const STREAM_DIM = '#8a8f98'

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

function renderLines(lines: string[], key: string, tone: 'body' | 'dim' | 'err' = 'body'): React.ReactNode {
  const fg = tone === 'err' ? theme.err : tone === 'dim' ? STREAM_DIM : STREAM_TEXT
  return (
    <box key={key} flexDirection="column">
      {lines.length === 0 ? <text fg={fg}>{' '}</text> : lines.map((line, i) => (
        <text key={`${key}-${i}`} fg={fg}>{line.length > 0 ? line : ' '}</text>
      ))}
    </box>
  )
}

function renderBlock(block: NormalizedEventBlock, key: string): React.ReactNode {
  const headerTone = block.tone === 'err' ? 'err' : 'dim'
  return (
    <box key={key} flexDirection="column" rowGap={1}>
      <text fg={headerTone === 'err' ? theme.err : STREAM_DIM}>{block.header}</text>
      {renderLines(block.body, `${key}-body`, block.tone)}
      {block.meta?.length ? renderLines(block.meta, `${key}-meta`, 'dim') : null}
    </box>
  )
}

export function LiveTail({ events, subagentId }: LiveTailProps): React.ReactNode {
  if (subagentId === null) {
    return (
      <box flexDirection="column">
        <text fg={STREAM_DIM}>No active session. Start or dispatch an agent to see live output here.</text>
      </box>
    )
  }

  const tail = normalizeStreamEvents(events).slice(-MAX_TAIL_ROWS)
  return (
    <box flexDirection="column" rowGap={1}>
      {tail.length === 0 ? (
        <text fg={STREAM_DIM}>Waiting for agent events…</text>
      ) : tail.map((block, i) => renderBlock(block, `${block.type}-${i}`))}
    </box>
  )
}
