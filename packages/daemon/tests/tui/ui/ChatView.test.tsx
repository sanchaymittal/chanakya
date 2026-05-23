import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React, { useState } from 'react'
import { ChatView } from '../../../src/tui/ui/ChatView.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

describe('ChatView', () => {
  it('renders LiveTail empty-state when no subagent selected', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={[]}
        subagentId={null}
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('No active session')
  })

  it('renders live stream summaries when subagent selected', async () => {
    const events = [
      { type: 'thought', text: 'thinking about it' },
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events}
        subagentId="uuid-1"
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('thinking')
    expect(frame).toContain('thinking about it')
  })

  it('renders live stream events in chronological order', async () => {
    const events = [
      { type: 'agent_init_started' },
      { type: 'tool_call', name: 'ls', args: { path: '/tmp' }, callId: 'c1' },
      { type: 'message', text: 'committed message' },
      { type: 'tool_result', callId: 'c1', result: { ok: true } },
      { type: 'usage', inputTokens: 10, outputTokens: 4, cachedTokens: 2, reasoningOutputTokens: 1, durationMs: 99 },
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events as never}
        subagentId="uuid-1"
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
      />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('path: /tmp')
    expect(frame).toContain('committed message')
    expect(frame).toContain('result')
    expect(frame).toContain('in=10')
    expect(frame).toContain('reasoning=1')
  })

  it('opens the active stream at the latest event by default', async () => {
    const events = Array.from({ length: 20 }, (_, index) => ({
      type: 'message',
      text: `message ${index + 1}`,
    })) as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events}
        subagentId="uuid-2"
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        focus="panel"
        panelFocus="active"
      />,
      { width: 120, height: 8 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('message 20')
    expect(frame).not.toMatch(/(^|\n)\s*message 1\s*(\n|$)/)
  })

  it('opens completed session history at the latest event by default', async () => {
    const events = Array.from({ length: 20 }, (_, index) => ({
      type: 'message',
      text: `history message ${index + 1}`,
    })) as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events}
        subagentId="hist-2"
        active={[]}
        history={[{
          subagentId: 'hist-2',
          adapter: 'gemini',
          phase: 'done',
          startedAt: Date.now() - 120_000,
          lastEventTs: new Date(Date.now() - 60_000).toISOString(),
          wallSec: 60,
        }]}
        selectedActiveId={null}
        selectedHistoryId="hist-2"
        focus="panel"
        panelFocus="history"
        viewingHistory={true}
      />,
      { width: 120, height: 8 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('history message 20')
    expect(frame).not.toContain('history message 18')
  })

  it('renders tool calls and results with real tool details', async () => {
    const events = [
      { type: 'tool_call', name: 'run_bash', args: { command: 'ls -la src/adapters', cwd: '/repo' }, callId: 'call_1' },
      { type: 'tool_result', callId: 'call_1', result: { stdout: 'src/\npackage.json\nREADME.md\n', exitCode: 0 } },
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events}
        subagentId="uuid-3"
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        focus="panel"
        panelFocus="active"
      />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('$ ls -la src/adapters')
    expect(frame).toContain('cwd: /repo')
    expect(frame).toContain('id: call_1')
    expect(frame).toContain('tool result · run_bash · exit 0')
    expect(frame).toContain('src/')
    expect(frame).toContain('package.json')
    expect(frame).toContain('README.md')
  })

  it('commit cursor is monotonic across re-renders with same subagentId (no duplicates)', async () => {
    // Inject a mock emitter via the _emitter prop so we can count commitRow
    // calls without needing a real TTY or fighting module mock resolution.
    // The injected emitter is available synchronously (no useEffect lag), so
    // commit-class events are visible from the very first render.
    const commitRow = vi.fn()
    const mockEmitter = {
      commitRow,
      resize: vi.fn(),
      dispose: vi.fn(),
    }

    const events1: AgentEvent[] = [
      { type: 'tool_call', name: 'ls', callId: 'c1' } as AgentEvent,
      { type: 'message', text: 'hi' } as AgentEvent,
    ]
    const events2: AgentEvent[] = [
      ...events1,
      { type: 'tool_call', name: 'cat', callId: 'c2' } as AgentEvent,
    ]
    const events3: AgentEvent[] = [
      { type: 'tool_call', name: 'pwd', callId: 'c3' } as AgentEvent,
    ]

    // Use a stateful wrapper to drive prop changes (testRender has no rerender()).
    let setEventsRef!: (e: AgentEvent[]) => void
    let setIdRef!: (s: string) => void

    function Harness({ initialEvents, initialId }: { initialEvents: AgentEvent[]; initialId: string }) {
      const [evs, setEvs] = useState<AgentEvent[]>(initialEvents)
      const [sid, setSid] = useState<string>(initialId)
      setEventsRef = setEvs
      setIdRef = setSid
      return (
        <ChatView
          events={evs}
          subagentId={sid}
          active={[]}
          history={[{
            subagentId: 'hist-1',
            adapter: 'gemini',
            phase: 'error',
            startedAt: Date.now() - 120_000,
            lastEventTs: new Date(Date.now() - 60_000).toISOString(),
            wallSec: 60,
          }]}
          selectedActiveId={null}
          selectedHistoryId={null}
          _emitter={mockEmitter}
        />
      )
    }

    const { renderOnce } = await testRender(
      <Harness initialEvents={events1} initialId="uuid-1" />,
      { width: 120, height: 24 },
    )

    // Render 1: mount with events1 (tool_call=commit, message=commit → 2 commits)
    await renderOnce()
    expect(commitRow).toHaveBeenCalledTimes(2)

    // Render 2: same subagentId, one new commit event appended.
    // The cursor must advance monotonically: only 1 new call (not 2 re-emitted duplicates).
    await act(async () => { setEventsRef(events2) })
    await renderOnce()
    expect(commitRow).toHaveBeenCalledTimes(3)

    // Render 3: switch subagentId — cursor resets BEFORE the for-loop.
    // events3 has 1 commit-class event → exactly 1 new call (total 4).
    await act(async () => {
      setEventsRef(events3)
      setIdRef('uuid-2')
    })
    await renderOnce()
    expect(commitRow).toHaveBeenCalledTimes(4)
  })

  it('does not commit history preview events into terminal scrollback', async () => {
    const commitRow = vi.fn()
    const mockEmitter = {
      commitRow,
      resize: vi.fn(),
      dispose: vi.fn(),
    }
    const events = [
      { type: 'subagent_started', agent: 'gemini', cwd: '/repo', intent: 'audit history' },
      { type: 'tool_call', name: 'ls', callId: 'c1' },
      { type: 'message', text: 'history output' },
      { type: 'error', message: 'failed' },
    ] as AgentEvent[]

    const { renderOnce, captureCharFrame } = await testRender(
      <ChatView
        events={events}
        subagentId="hist-1"
        active={[]}
        history={[{
          subagentId: 'hist-1',
          adapter: 'gemini',
          phase: 'error',
          startedAt: Date.now() - 120_000,
          lastEventTs: new Date(Date.now() - 60_000).toISOString(),
          wallSec: 60,
        }]}
        selectedActiveId={null}
        selectedHistoryId="hist-1"
        viewingHistory={true}
        panelFocus="history"
        _emitter={mockEmitter}
      />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('history output')
    expect(commitRow).not.toHaveBeenCalled()
  })

  it('renders composer below LiveTail, then statusline above ActiveHistoryPanel', async () => {
    const events = [
      { type: 'thought', text: 'one' },
    ] as const
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events as never}
        subagentId="uuid-1"
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        composer={<text>input prompt</text>}
        statusline={<text>statusline row</text>}
      />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const composerLine = lines.findIndex((l) => l.includes('input prompt'))
    const statuslineLine = lines.findIndex((l) => l.includes('statusline row'))
    const panelLine = lines.findIndex((l) => l.includes('no subagents'))
    expect(composerLine).toBeGreaterThanOrEqual(0)
    expect(statuslineLine).toBeGreaterThan(composerLine)
    expect(panelLine).toBeGreaterThan(statuslineLine)
  })

  describe('viewingHistory renders preview in the main pane', () => {
    it('renders history event summaries above the selector', async () => {
      const events = [
        { type: 'subagent_started', agent: 'gemini', cwd: '/x', intent: 'review pr' },
        { type: 'error', message: 'failed' },
      ] as AgentEvent[]
      const { captureCharFrame, renderOnce } = await testRender(
        <ChatView
          events={events}
          subagentId="hist-1"
          active={[]}
          history={[{
            subagentId: 'hist-1',
            adapter: 'gemini',
            phase: 'error',
            startedAt: Date.now() - 120_000,
            lastEventTs: new Date(Date.now() - 60_000).toISOString(),
            wallSec: 60,
          }]}
          selectedActiveId={null}
          selectedHistoryId="hist-1"
          focus="panel"
          panelFocus="history"
          viewingHistory={true}
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      const frame = captureCharFrame()
      expect(frame).toContain('history session hist-1')
      expect(frame).toContain('session')
      expect(frame).toContain('gemini · /x')
      expect(frame).not.toContain('intent=review pr')
      expect(frame).toContain('failed')
      expect(frame).not.toContain('HISTORY')
    })

    it('renders plain transcript text without markdown highlights', async () => {
      const events = [
        { type: 'subagent_started', agent: 'gemini', model: 'gemini-2.5-flash', cwd: '/repo', intent: 'long investigation prompt that should not fill the transcript body' },
        { type: 'message', text: '**Telemetry**\n- harvests usage\n- keeps summary' },
        { type: 'usage', sessionLevel: true, inputTokens: 100, outputTokens: 20, cachedTokens: 5, durationMs: 1000 },
        { type: 'done', summary: 'finished' },
      ] as AgentEvent[]
      const { captureCharFrame, renderOnce } = await testRender(
        <ChatView
          events={events}
          subagentId="hist-2"
          active={[]}
          history={[]}
          selectedActiveId={null}
          selectedHistoryId="hist-2"
          focus="panel"
          panelFocus="history"
          viewingHistory={true}
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      const frame = captureCharFrame()
      expect(frame).toContain('Telemetry')
      expect(frame).toContain('• harvests usage')
      expect(frame).toContain('tokens in=100 out=20 cached=5')
      expect(frame).toContain('finished')
      expect(frame).not.toContain('**Telemetry**')
      expect(frame).not.toContain('[assistant]')
      expect(frame).not.toContain('[meta]')
      expect(frame).not.toContain('long investigation prompt')
    })

    it('renders history tool calls and results with real tool details', async () => {
      const events = [
        { type: 'tool_call', name: 'read_file', args: { path: 'packages/adapters/src/adapter.ts' }, callId: 'call_2' },
        { type: 'tool_result', callId: 'call_2', result: { stdout: 'export type AgentEvent = ...', exitCode: 0 } },
      ] as AgentEvent[]
      const { captureCharFrame, renderOnce } = await testRender(
        <ChatView
          events={events}
          subagentId="hist-3"
          active={[]}
          history={[{
            subagentId: 'hist-3',
            adapter: 'gemini',
            phase: 'done',
            startedAt: Date.now() - 120_000,
            lastEventTs: new Date(Date.now() - 60_000).toISOString(),
            wallSec: 60,
          }]}
          selectedActiveId={null}
          selectedHistoryId="hist-3"
          focus="panel"
          panelFocus="history"
          viewingHistory={true}
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      const frame = captureCharFrame()
    expect(frame).toContain('tool result')
    expect(frame).toContain('exit 0')
    expect(frame).toContain('id: call_2')
    })

    it('shows a waiting state when an active stream has no events yet', async () => {
      const { captureCharFrame, renderOnce } = await testRender(
        <ChatView
          events={[]}
          subagentId="run-1"
          active={[]}
          history={[]}
          selectedActiveId={null}
          selectedHistoryId={null}
          focus="panel"
          panelFocus="active"
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      expect(captureCharFrame()).toContain('Waiting for agent events…')
    })

    it('scrolls the active stream without moving footer chrome', async () => {
      const events = Array.from({ length: 30 }, (_, index) => ({
        type: 'message',
        text: `active message ${index + 1}`,
      })) as AgentEvent[]
      const { captureCharFrame, renderOnce, mockMouse } = await testRender(
        <ChatView
          events={events}
          subagentId="run-2"
          active={[]}
          history={[]}
          selectedActiveId="run-2"
          selectedHistoryId={null}
          composer={<text>composer footer</text>}
          statusline={<text>statusline footer</text>}
          focus="panel"
          panelFocus="active"
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      const before = captureCharFrame()
      expect(before).toContain('active message 30')
      expect(before).toContain('statusline footer')

      await act(async () => {
        await mockMouse.scroll(12, 8, 'up')
        await new Promise((r) => setTimeout(r, 30))
      })
      await renderOnce()

      const after = captureCharFrame()
      expect(after).toContain('statusline footer')
      expect(after).toContain('active message 28')
      expect(after).not.toContain('active message 30')
    })

    it('scrolls the transcript pane without moving footer chrome', async () => {
      const events = Array.from({ length: 24 }, (_, index) => ({
        type: 'message',
        text: `message ${index + 1}`,
      })) as AgentEvent[]
      const { captureCharFrame, renderOnce, mockMouse } = await testRender(
        <ChatView
          events={events}
          subagentId="hist-3"
          active={[]}
          history={[]}
          selectedActiveId={null}
          selectedHistoryId="hist-3"
          composer={<text>composer footer</text>}
          statusline={<text>statusline footer</text>}
          focus="panel"
          panelFocus="history"
          viewingHistory={true}
        />,
        { width: 120, height: 24 },
      )
      await renderOnce()
      const before = captureCharFrame()
      expect(before).toContain('history session hist-3')
      expect(before).toContain('message 24')
      expect(before).toContain('statusline footer')

      await act(async () => {
        await mockMouse.scroll(12, 8, 'down')
        await new Promise((r) => setTimeout(r, 30))
      })
      await renderOnce()
      const after = captureCharFrame()
      expect(after).toContain('history session hist-3')
      expect(after).not.toContain('message 18')
      expect(after).toContain('message 24')
      expect(after).toContain('statusline footer')
    })
  })

  it('renders LiveTail + ActiveHistoryPanel when focus=panel', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={[]}
        subagentId={null}
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        focus="panel"
        panelFocus="active"
      />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // Panel renders (empty state), modal doesn't
    expect(frame).toContain('no subagents')
    expect(frame).toContain('Esc chat')  // HintLine panel hint
  })
})
