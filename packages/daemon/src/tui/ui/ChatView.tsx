import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useKeyboard, useTerminalDimensions } from '@opentui/react'
import type { ScrollBoxRenderable } from '@opentui/core'
import { LiveTail, MAX_TAIL_ROWS } from './LiveTail.js'
import { ActiveHistoryPanel } from './ActiveHistoryPanel.js'
import { HintLine } from './HintLine.js'
import { theme } from './theme.js'
import { classifyEvent } from '../render/streaming.js'
import { createScrollbackEmitter, detectMultiplexer, type ScrollbackEmitter } from '../render/scrollback.js'
import type { AgentEvent, HistoryRow } from '../render/types.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Focus, PanelFocus, SwitcherFocus } from './HintLine.js'
import { transcriptFromEvents, type TranscriptRow } from '../../transcript.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
  active: SubRow[]
  history: HistoryRow[]
  selectedActiveId: string | null
  selectedHistoryId: string | null
  log?: string[]
  composer?: React.ReactNode
  statusline?: React.ReactNode
  switcher?: React.ReactNode
  viewingHistory?: boolean
  /** @internal test-only: inject a pre-built emitter instead of creating one */
  _emitter?: ScrollbackEmitter
  /** Focus state — consumed in T14 to render DetailModal and HintLine */
  focus?: Focus
  panelFocus?: PanelFocus
  switcherFocus?: SwitcherFocus | null
  showBottomPanel?: boolean
}

const MAX_PANEL_ROWS = 14  // ActiveHistoryPanel worst case: 2 headers + 5+5 visible + 2 empty-state
const VIEWPORT_HEIGHT = MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2  // LiveTail + panel + Statusline + Composer
const HISTORY_TEXT = '#ffffff'
const HISTORY_DIM = '#8a8f98'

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
      return `user: ${a.text ?? ''}`
    case 'message':
      return `message: ${a.text ?? ''}`
    case 'done':
      return `done: ${a.summary ?? ''}`
    case 'error':
      return `error: ${a.message ?? ''}`
    case 'agent_init_ok':
      return 'agent_init_ok'
    case 'agent_init_failed':
      return `agent_init_failed: ${a.reason ?? a.message ?? ''}`
    default:
      return JSON.stringify(e)
  }
}

function compactPreviewText(text: string, max = 180): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= max) return singleLine
  return `${singleLine.slice(0, Math.max(0, max - 1))}…`
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  return lines.length > 0 ? lines : ['']
}

function normalizeTranscriptLine(line: string): string {
  return line
    .replace(/^\s*[-*]\s+/, '• ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
}

function renderPlainBlock(lines: string[], key: string, label: string, tone: 'body' | 'dim' | 'err' = 'body'): React.ReactNode {
  const fg = tone === 'body' ? HISTORY_TEXT : tone === 'err' ? theme.err : HISTORY_DIM
  return (
    <box key={key} flexDirection="column">
      <text fg={HISTORY_DIM}>{label}</text>
      {lines.map((line, i) => (
        <text key={`${key}-line-${i}`} fg={fg}>{normalizeTranscriptLine(line).length > 0 ? normalizeTranscriptLine(line) : ' '}</text>
      ))}
    </box>
  )
}

function renderHistoryRow(row: TranscriptRow, index: number): React.ReactNode {
  const key = `${row.eventType}-${index}`
  switch (row.kind) {
    case 'metadata': {
      if (row.eventType !== 'subagent_started') {
        return <text key={key} fg={HISTORY_DIM}>{row.text}</text>
      }
      const data = row.data ?? {}
      const agent = typeof data.agent === 'string' ? data.agent : 'unknown'
      const model = typeof data.model === 'string' ? data.model : ''
      const cwd = typeof data.cwd === 'string' ? data.cwd : ''
      return (
        <box key={key} flexDirection="column">
          <text fg={HISTORY_DIM}>{'session'}</text>
          <text fg={HISTORY_DIM}>{[agent, model, cwd].filter(Boolean).map((part) => compactPreviewText(part, 64)).join(' · ')}</text>
        </box>
      )
    }
    case 'assistant':
      return renderPlainBlock(splitLines(row.text), key, 'assistant', 'body')
    case 'user':
      return renderPlainBlock(splitLines(row.text), key, 'user', 'body')
    case 'thought':
      return renderPlainBlock(splitLines(row.text), key, 'thought', 'dim')
    case 'tool':
      return renderPlainBlock(splitLines(row.text), key, row.eventType.replace(/^tool_/, 'tool '), 'dim')
    case 'usage': {
      const data = row.data ?? {}
      const input = typeof data.inputTokens === 'number' ? data.inputTokens : 0
      const output = typeof data.outputTokens === 'number' ? data.outputTokens : 0
      const cached = typeof data.cachedTokens === 'number' ? data.cachedTokens : 0
      const duration = typeof data.durationMs === 'number' ? ` · ${data.durationMs}ms` : ''
      return renderPlainBlock([`tokens in=${input} out=${output} cached=${cached}${duration}`], key, 'usage', 'dim')
    }
    case 'terminal':
      return renderPlainBlock(splitLines(row.text || row.eventType), key, row.eventType, 'body')
    case 'error':
      return renderPlainBlock(splitLines(row.text), key, row.eventType, 'err')
    default:
      return renderPlainBlock(splitLines(row.text), key, row.eventType, 'dim')
  }
}

export function ChatView({
  events,
  subagentId,
  active,
  history,
  selectedActiveId,
  selectedHistoryId,
  log = [],
  composer,
  statusline,
  switcher,
  viewingHistory = false,
  focus = 'composer',
  panelFocus = 'active',
  switcherFocus = null,
  showBottomPanel = true,
  _emitter: injectedEmitter,
}: ChatViewProps): React.ReactNode {
  const { height, width } = useTerminalDimensions()
  const compactLayout = height < 20
  const emitter = useRef<ScrollbackEmitter | null>(injectedEmitter ?? null)
  const committedCount = useRef<number>(0)
  const prevSubagentId = useRef(subagentId)
  const historyScrollRef = useRef<ScrollBoxRenderable | null>(null)
  const activeScrollRef = useRef<ScrollBoxRenderable | null>(null)
  const [activeAutoFollow, setActiveAutoFollow] = useState(true)
  const [activeNewEvents, setActiveNewEvents] = useState(0)
  const prevActiveEventCount = useRef(events.length)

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

  useEffect(() => {
    if (!viewingHistory) return
    historyScrollRef.current?.focus()
    historyScrollRef.current?.scrollTo({ x: 0, y: 0 })
  }, [subagentId, viewingHistory])

  const scrollHistory = (delta: number, unit: 'step' | 'viewport' = 'step'): void => {
    historyScrollRef.current?.scrollBy(delta, unit)
  }

  const onHistoryMouseScroll = (event: any): void => {
    if (!viewingHistory) return
    const direction = event.scroll?.direction
    const delta = event.scroll?.delta ?? 1
    if (direction === 'up') {
      scrollHistory(-delta, 'step')
    } else if (direction === 'down') {
      scrollHistory(delta, 'step')
    }
  }

  useKeyboard((key) => {
    if (!viewingHistory) return
    let handled = false
    if (key.name === 'up' || key.sequence === 'k') {
      scrollHistory(-1, 'step')
      handled = true
    } else if (key.name === 'down' || key.sequence === 'j') {
      scrollHistory(1, 'step')
      handled = true
    } else if (key.name === 'pageup') {
      scrollHistory(-1, 'viewport')
      handled = true
    } else if (key.name === 'pagedown') {
      scrollHistory(1, 'viewport')
      handled = true
    } else if (key.name === 'home' || key.sequence === 'g') {
      historyScrollRef.current?.scrollTo({ x: 0, y: 0 })
      handled = true
    } else if (key.name === 'end' || key.sequence === 'G') {
      historyScrollRef.current?.scrollTo({ x: 0, y: historyScrollRef.current?.scrollHeight ?? 0 })
      handled = true
    }
    if (handled) {
      key.preventDefault()
      key.stopPropagation()
    }
  })

  const activeStreamHeight = Math.max(4, height - (showBottomPanel ? 14 : 8))

  useLayoutEffect(() => {
    if (viewingHistory) return
    setActiveAutoFollow(true)
    setActiveNewEvents(0)
    prevActiveEventCount.current = events.length
    const ref = activeScrollRef.current
    if (!ref) return
    ref.scrollTo({ x: 0, y: ref.scrollHeight })
  }, [subagentId, viewingHistory])

  useLayoutEffect(() => {
    if (viewingHistory || subagentId === null) return
    const ref = activeScrollRef.current
    if (!ref) return
    if (activeAutoFollow) {
      setActiveNewEvents(0)
      ref.scrollTo({ x: 0, y: ref.scrollHeight })
      prevActiveEventCount.current = events.length
    } else {
      const delta = Math.max(0, events.length - prevActiveEventCount.current)
      if (delta > 0) setActiveNewEvents((n) => n + delta)
    }
    prevActiveEventCount.current = events.length
  }, [events.length, activeAutoFollow, subagentId, viewingHistory, activeStreamHeight])

  useLayoutEffect(() => {
    if (!viewingHistory || subagentId === null) return
    const ref = historyScrollRef.current
    if (!ref) return
    ref.scrollTo({ x: 0, y: ref.scrollHeight })
  }, [subagentId, viewingHistory, events.length, height, width])

  const syncActiveFollowState = (): void => {
    const ref = activeScrollRef.current
    if (!ref) return
    const atBottom = ref.scrollTop >= Math.max(0, ref.scrollHeight - activeStreamHeight - 1)
    setActiveAutoFollow(atBottom)
    if (atBottom) setActiveNewEvents(0)
  }

  const scrollActive = (delta: number | { x: number; y: number }, unit?: 'absolute' | 'viewport' | 'content' | 'step'): void => {
    const ref = activeScrollRef.current
    if (!ref) return
    ref.scrollBy(delta, unit)
    syncActiveFollowState()
  }

  const onActiveMouseScroll = (event: any): void => {
    if (viewingHistory || subagentId === null) return
    const direction = event.scroll?.direction
    const delta = event.scroll?.delta ?? 1
    if (direction === 'up') {
      setActiveAutoFollow(false)
      scrollActive(-delta, 'step')
    } else if (direction === 'down') {
      scrollActive(delta, 'step')
    }
  }

  useKeyboard((key) => {
    if (viewingHistory || subagentId === null) return
    if (focus !== 'panel' || panelFocus !== 'active') return
    const atBottom = (): void => {
      const ref = activeScrollRef.current
      if (!ref) return
      const bottom = ref.scrollHeight
      ref.scrollTo({ x: 0, y: bottom })
      setActiveAutoFollow(true)
      setActiveNewEvents(0)
    }
    if (key.name === 'pageup' || key.sequence === 'k') {
      setActiveAutoFollow(false)
      scrollActive(-1, key.name === 'pageup' ? 'viewport' : 'step')
      key.preventDefault()
      key.stopPropagation()
      return
    }
    if (key.name === 'pagedown' || key.sequence === 'j') {
      scrollActive(1, key.name === 'pagedown' ? 'viewport' : 'step')
      key.preventDefault()
      key.stopPropagation()
      return
    }
    if (key.name === 'home' || key.sequence === 'g') {
      setActiveAutoFollow(false)
      activeScrollRef.current?.scrollTo({ x: 0, y: 0 })
      key.preventDefault()
      key.stopPropagation()
      return
    }
    if (key.name === 'end' || key.sequence === 'G') {
      atBottom()
      key.preventDefault()
      key.stopPropagation()
    }
  })

  const transcriptHeight = Math.max(4, height - 7)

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
  if (viewingHistory) {
    // History preview is an in-pane read-only view. Do not write its events
    // into terminal scrollback, or they remain visible after Esc returns to chat.
    committedCount.current = events.length
  } else {
    for (let i = committedCount.current; i < events.length; i++) {
      if (classifyEvent(events[i]) === 'commit') {
        emitter.current?.commitRow(summarizeForScrollback(events[i]))
      }
    }
    committedCount.current = events.length
  }

  const liveEvents = events
  const historyPreview = transcriptFromEvents(subagentId ?? '', events)
  return (
    <box flexDirection="column">
      {switcher ? (
        <box flexDirection="column">
          {switcher}
        </box>
      ) : viewingHistory ? (
        <>
          <box flexDirection="column">
            <text fg={HISTORY_DIM}>{`history session ${subagentId ?? ''}`}</text>
            <text fg={HISTORY_DIM}>{'─'.repeat(Math.max(1, width))}</text>
          </box>
          <scrollbox
            key={subagentId ?? 'history'}
            ref={historyScrollRef as React.Ref<ScrollBoxRenderable>}
            focused={true}
            stickyScroll={true}
            stickyStart="bottom"
            viewportCulling={true}
            scrollY={true}
            backgroundColor="#000000"
            height={transcriptHeight}
            onMouseScroll={onHistoryMouseScroll}
          >
            <box flexDirection="column" rowGap={1}>
              {historyPreview.rows.length === 0 ? (
                <text fg={HISTORY_DIM}>no history events found</text>
              ) : historyPreview.rows.map((row, index) => renderHistoryRow(row, index))}
            </box>
          </scrollbox>
        </>
      ) : subagentId === null ? (
        <box flexDirection="column">
          <text fg={HISTORY_DIM}>No active session. Start or dispatch an agent to see live output here.</text>
        </box>
      ) : liveEvents.length === 0 ? (
        <box flexDirection="column" justifyContent="center" alignItems="center" height={activeStreamHeight}>
          <text fg={HISTORY_DIM}>Waiting for agent events…</text>
        </box>
      ) : (
        <box flexDirection="column">
          <scrollbox
            key={subagentId ?? 'active'}
            ref={activeScrollRef}
            focused={focus === 'panel' && panelFocus === 'active'}
            stickyScroll={activeAutoFollow}
            stickyStart="bottom"
            viewportCulling={true}
            scrollY={true}
            backgroundColor="#000000"
            height={activeStreamHeight}
            onMouseScroll={onActiveMouseScroll}
          >
            <LiveTail events={liveEvents} subagentId={subagentId} />
          </scrollbox>
          {!activeAutoFollow && activeNewEvents > 0 ? (
            <text fg={HISTORY_DIM}>{`new events below · ${activeNewEvents}`}</text>
          ) : null}
        </box>
      )}
      {log.length > 0 && !viewingHistory ? (
        <box flexDirection="column">
          {log.slice(-3).map((entry, index) => (
            <text key={`${entry}-${index}`}>{entry}</text>
          ))}
        </box>
      ) : null}
      <box flexGrow={1} />
      {composer}
      {statusline}
      {showBottomPanel && !compactLayout && !viewingHistory ? (
        <>
          <text fg={theme.dim}>{'─'.repeat(Math.max(1, width))}</text>
          <ActiveHistoryPanel
            active={active}
            history={history}
            selectedActiveId={selectedActiveId}
            selectedHistoryId={selectedHistoryId}
            panelFocus={panelFocus ?? 'active'}
          />
        </>
      ) : null}
      {!compactLayout ? (
        <HintLine
          focus={focus ?? 'composer'}
          panelFocus={panelFocus ?? 'active'}
          viewingHistory={viewingHistory}
          switcherFocus={switcherFocus}
        />
      ) : null}
    </box>
  )
}
