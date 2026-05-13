import React, { useEffect, useRef } from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { LiveTail } from './LiveTail.js'
import { classifyEvent } from '../render/streaming.js'
import { createScrollbackEmitter, detectMultiplexer, type ScrollbackEmitter } from '../render/scrollback.js'
import type { AgentEvent } from '../render/types.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
}

const VIEWPORT_HEIGHT = 3 // LiveTail row + Statusline row + Composer row at bottom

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

export function ChatView({ events, subagentId }: ChatViewProps): React.ReactNode {
  const { height } = useTerminalDimensions()
  const emitter = useRef<ScrollbackEmitter | null>(null)
  const committedCount = useRef<number>(0)

  // Initialize ScrollbackEmitter once per mount (outside test env).
  useEffect(() => {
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

  // When subagent changes, reset the committed cursor (we re-mount the
  // scroll position for the new subagent's event stream).
  useEffect(() => {
    committedCount.current = 0
  }, [subagentId])

  // Commit every new commit-class event since the last render. The commit
  // cursor advances monotonically through `events` (subagent jsonl is
  // append-only so indices are stable).
  for (let i = committedCount.current; i < events.length; i++) {
    if (classifyEvent(events[i]) === 'commit') {
      emitter.current?.commitRow(summarizeForScrollback(events[i]))
    }
  }
  committedCount.current = events.length

  const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
  return <LiveTail events={inlineEvents} subagentId={subagentId} />
}
