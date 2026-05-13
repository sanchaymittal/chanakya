import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React, { useState } from 'react'
import { ChatView } from '../../src/ui/ChatView.js'
import type { AgentEvent } from '../../src/render/types.js'

describe('ChatView', () => {
  it('renders LiveTail empty-state when no subagent selected', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={[]} subagentId={null} active={[]} history={[]} selectedId={null} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents active')
  })

  it('renders LiveTail event summaries when subagent selected', async () => {
    const events = [
      { type: 'thought', text: 'thinking about it' },
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={events} subagentId="uuid-1" active={[]} history={[]} selectedId={null} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('thought: thinking about it')
  })

  it('renders only tail-class events inline; commit events absent from frame', async () => {
    const events = [
      { type: 'tool_call', name: 'ls', callId: 'c1' },     // commit
      { type: 'thought', text: 'thinking inline' },        // tail
      { type: 'message', text: 'committed message' },      // commit
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={events as never} subagentId="uuid-1" active={[]} history={[]} selectedId={null} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('thought: thinking inline')
    expect(frame).not.toContain('tool_call ls')
    expect(frame).not.toContain('committed message')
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
      return <ChatView events={evs} subagentId={sid} active={[]} history={[]} selectedId={null} _emitter={mockEmitter} />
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

  it('renders ActiveHistoryPanel below LiveTail', async () => {
    const events = [
      { type: 'thought', text: 'one' },
    ] as const
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView
        events={events as never}
        subagentId="uuid-1"
        active={[]}
        history={[]}
        selectedId={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const thoughtLine = lines.findIndex((l) => l.includes('thought: one'))
    const panelLine = lines.findIndex((l) => l.includes('no subagents'))
    expect(thoughtLine).toBeGreaterThanOrEqual(0)
    expect(panelLine).toBeGreaterThan(thoughtLine)
  })
})
