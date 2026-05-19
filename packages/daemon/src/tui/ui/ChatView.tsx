import React, { useEffect, useRef } from 'react'
import { useTerminalDimensions } from '@opentui/react'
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
import { parseMarkdown, type MdNode } from '../render/markdown.js'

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
  historyScrollOffset?: number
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

function renderPreviewMarkdownNode(node: MdNode, key: number): React.ReactNode {
  switch (node.type) {
    case 'text':
      return <span key={key} fg={theme.fg}>{node.content}</span>
    case 'bold':
      return <b key={key} fg={theme.fg}>{node.content}</b>
    case 'italic':
      return <i key={key} fg={theme.dim}>{node.content}</i>
    case 'code':
      return <span key={key} fg={theme.info} bg={theme.muted}>{node.content}</span>
    case 'bullet':
      return <text key={key} fg={theme.fg}>{`• ${node.content}`}</text>
    case 'numbered':
      return <text key={key} fg={theme.fg}>{`${node.number}. ${node.content}`}</text>
    case 'header':
      return <text key={key} fg={theme.accent}><b>{node.content}</b></text>
    case 'codeblock':
      return (
        <box key={key} border={true} borderStyle="single" backgroundColor={theme.muted} padding={1}>
          <text fg={theme.info}>{node.content}</text>
        </box>
      )
  }
}

function renderPreviewMarkdown(text: string, key: string): React.ReactNode {
  const nodes = parseMarkdown(text)
  const rows: React.ReactNode[] = []
  let inline: React.ReactNode[] = []
  let inlineKey = 0

  const flushInline = (): void => {
    if (inline.length === 0) return
    rows.push(<text key={`${key}-inline-${inlineKey++}`}>{inline}</text>)
    inline = []
  }

  nodes.forEach((node, index) => {
    if (node.type === 'bullet' || node.type === 'numbered' || node.type === 'header' || node.type === 'codeblock') {
      flushInline()
      rows.push(renderPreviewMarkdownNode(node, index))
    } else {
      inline.push(renderPreviewMarkdownNode(node, index))
    }
  })
  flushInline()

  return <box key={key} flexDirection="column">{rows}</box>
}

function renderHistoryPreviewRow(row: TranscriptRow, index: number): React.ReactNode {
  const key = `${row.eventType}-${index}`
  switch (row.kind) {
    case 'metadata': {
      if (row.eventType !== 'subagent_started') {
        return <text key={key} fg={theme.dim}>{row.text}</text>
      }
      const data = row.data ?? {}
      const agent = typeof data.agent === 'string' ? data.agent : 'unknown'
      const model = typeof data.model === 'string' ? data.model : ''
      const cwd = typeof data.cwd === 'string' ? data.cwd : ''
      return (
        <text key={key} fg={theme.dim}>
          {[agent, model, cwd].filter(Boolean).map((part) => compactPreviewText(part, 64)).join(' · ')}
        </text>
      )
    }
    case 'assistant':
      return renderPreviewMarkdown(row.text, key)
    case 'user':
      return (
        <box key={key} backgroundColor={theme.muted} padding={1}>
          <text fg={theme.fg}>{`> ${compactPreviewText(row.text, 220)}`}</text>
        </box>
      )
    case 'thought':
      return <text key={key} fg={theme.dim}>{compactPreviewText(row.text, 220)}</text>
    case 'tool':
      return <text key={key} fg={theme.info}>{`${row.eventType.replace(/^tool_/, '')}: ${compactPreviewText(row.text, 160)}`}</text>
    case 'usage': {
      const data = row.data ?? {}
      const input = typeof data.inputTokens === 'number' ? data.inputTokens : 0
      const output = typeof data.outputTokens === 'number' ? data.outputTokens : 0
      const cached = typeof data.cachedTokens === 'number' ? data.cachedTokens : 0
      const duration = typeof data.durationMs === 'number' ? ` · ${data.durationMs}ms` : ''
      return <text key={key} fg={theme.dim}>{`tokens in=${input} out=${output} cached=${cached}${duration}`}</text>
    }
    case 'terminal':
      return <text key={key} fg={theme.ok}>{compactPreviewText(row.text || row.eventType, 220)}</text>
    case 'error':
      return <text key={key} fg={theme.err}>{compactPreviewText(row.text, 220)}</text>
    default:
      return <text key={key} fg={theme.dim}>{compactPreviewText(row.text, 220)}</text>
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
  historyScrollOffset = 0,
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

  const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
  const historyPreview = transcriptFromEvents(subagentId ?? '', events)
  const maxPreviewRows = Math.max(4, Math.min(18, height - 12))
  const maxHistoryOffset = Math.max(0, historyPreview.rows.length - maxPreviewRows)
  const previewOffset = Math.min(Math.max(0, historyScrollOffset), maxHistoryOffset)
  const previewRows = historyPreview.rows.slice(previewOffset, previewOffset + maxPreviewRows)
  const previewEnd = previewOffset + previewRows.length

  return (
    <box flexDirection="column">
      {switcher ? (
        <box flexDirection="column">
          {switcher}
        </box>
      ) : viewingHistory ? (
        <box flexDirection="column">
          <text fg={theme.accent}>
            {historyPreview.rows.length === 0
              ? `history session ${subagentId ?? ''}`
              : `history session ${subagentId ?? ''} · rows ${previewOffset + 1}-${previewEnd} of ${historyPreview.rows.length}`}
          </text>
          {historyPreview.rows.length === 0 ? (
            <text fg={theme.dim}>no history events found</text>
          ) : previewRows.map((row, index) => renderHistoryPreviewRow(row, index))}
        </box>
      ) : (
        <LiveTail events={inlineEvents} subagentId={subagentId} />
      )}
      {log.length > 0 ? (
        <box flexDirection="column">
          {log.slice(-3).map((entry, index) => (
            <text key={`${entry}-${index}`}>{entry}</text>
          ))}
        </box>
      ) : null}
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
