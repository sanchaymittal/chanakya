import React, { useEffect, useRef } from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { LiveTail, MAX_TAIL_ROWS } from './LiveTail.js'
import { ActiveHistoryPanel } from './ActiveHistoryPanel.js'
import { DetailModal } from './DetailModal.js'
import { HintLine } from './HintLine.js'
import { classifyEvent } from '../render/streaming.js'
import { createScrollbackEmitter, detectMultiplexer, type ScrollbackEmitter } from '../render/scrollback.js'
import type { AgentEvent, HistoryRow } from '../render/types.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Focus, PanelFocus } from './HintLine.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  /** @internal test-only: inject a pre-built emitter instead of creating one */
  _emitter?: ScrollbackEmitter
  /** Focus state — consumed in T14 to render DetailModal and HintLine */
  focus?: Focus
  panelFocus?: PanelFocus
  modalSubagentId?: string | null
  modalScroll?: number
}

const MAX_PANEL_ROWS = 14  // ActiveHistoryPanel worst case: 2 headers + 5+5 visible + 2 empty-state
const VIEWPORT_HEIGHT = MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2  // LiveTail + panel + Statusline + Composer

function isTestEnv(): boolean {
  // Avoid ANSI escape emission during vitest runs; tests assert on the
  // captureCharFrame() output (no real TTY) so ScrollbackEmitter would
  // pollute that output and break frame assertions.
  if (process.env.VITEST !== undefined) return true
  if (!process.stdout.isTTY) return true
  return false
}

function summarizeForScrollback(e: AgentEvent): string {
  const a = e as {
    type: string
    agent?: string
    cwd?: string
    text?: string
    name?: string
    callId?: string
    summary?: string
    message?: string
    reason?: string
  }
  switch (a.type) {
    case 'subagent_started':
      return `${a.agent ?? '?'}: subagent_started cwd=${a.cwd ?? '?'}`
    case 'tool_call':
      return `tool_call ${a.name ?? '?'} (${a.callId ?? '?'})`
    case 'tool_result':
      return `tool_result (${a.callId ?? '?'})`
    case 'user_prompt':
      return `user: ${(a.text ?? '').slice(0, 500)}`
    case 'message':
      return `message: ${(a.text ?? '').slice(0, 500)}`
    case 'done':
      return `done: ${(a.summary ?? '').slice(0, 500)}`
    case 'error':
      return `error: ${(a.message ?? '').slice(0, 500)}`
    case 'agent_init_ok':
      return 'agent_init_ok'
    case 'agent_init_failed':
      return `agent_init_failed: ${a.reason ?? a.message ?? ''}`
    default:
      return JSON.stringify(e).slice(0, 500)
  }
}

export function ChatView({
  events,
  subagentId,
  active,
  history,
  selectedId,
  focus = 'composer',
  panelFocus = 'active',
  modalSubagentId = null,
  modalScroll = 0,
  _emitter: injectedEmitter,
}: ChatViewProps): React.ReactNode {
  const { height } = useTerminalDimensions()
  const emitter = useRef<ScrollbackEmitter | null>(injectedEmitter ?? null)
  const committedCount = useRef<number>(0)
  const prevSubagentId = useRef(subagentId)

  // Initialize ScrollbackEmitter once per mount (outside test env).
  // Skip if an emitter was injected (test mode).
  useEffect(() => {
    if (injectedEmitter) return
    if (isTestEnv()) return
    emitter.current = createScrollbackEmitter({
      viewportHeight: VIEWPORT_HEIGHT,
      terminalHeight: height,
      multiplexer: detectMultiplexer(),
      write: (s) => { process.stdout.write(s) },
    })
    return () => {
      emitter.current?.dispose()
      emitter.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Forward terminal resize to the emitter.
  useEffect(() => {
    emitter.current?.resize(height)
  }, [height])

  // Commit every new commit-class event since the last render. The commit
  // cursor advances monotonically through `events` (subagent jsonl is
  // append-only so indices are stable).
  //
  // When the subagent changes, reset the cursor BEFORE the for-loop (not in
  // a useEffect) so the reset happens in the same render pass that sees the
  // new events. A useEffect reset would fire AFTER the render body loop,
  // causing the loop to advance the cursor to N, then the effect to reset it
  // to 0, then the next render to re-emit all N events as duplicates.
  if (prevSubagentId.current !== subagentId) {
    prevSubagentId.current = subagentId
    committedCount.current = 0
  }
  for (let i = committedCount.current; i < events.length; i++) {
    if (classifyEvent(events[i]) === 'commit') {
      emitter.current?.commitRow(summarizeForScrollback(events[i]))
    }
  }
  committedCount.current = events.length

  const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
  const isModal = focus === 'modal' && modalSubagentId !== null && modalSubagentId !== undefined

  return (
    <box flexDirection="column">
      {isModal ? (
        <DetailModal subagentId={modalSubagentId!} scrollOffset={modalScroll ?? 0} />
      ) : (
        <>
          <LiveTail events={inlineEvents} subagentId={subagentId} />
          <ActiveHistoryPanel
            active={active}
            history={history}
            selectedId={selectedId}
            panelFocus={focus === 'panel' ? (panelFocus ?? 'active') : null}
          />
        </>
      )}
      <HintLine focus={focus ?? 'composer'} panelFocus={panelFocus ?? 'active'} />
    </box>
  )
}
