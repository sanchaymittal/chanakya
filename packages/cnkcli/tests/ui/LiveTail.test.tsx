import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { LiveTail } from '../../src/ui/LiveTail.js'
import type { AgentEvent } from '../../src/render/types.js'

describe('LiveTail (opentui)', () => {
  it('renders prompt to select a subagent when subagentId is null', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={[]} subagentId={null} />
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents active')
  })

  it('renders the last MAX_TAIL_ROWS events when a subagent is selected', async () => {
    const events: AgentEvent[] = Array.from({ length: 20 }, (_, i) => ({
      type: 'message',
      text: `event ${i}`,
    })) as AgentEvent[]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('event 19')
    expect(frame).not.toContain('event 0')
  })

  it('summarizes each event type to a single readable line', async () => {
    const events: AgentEvent[] = [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x' } as AgentEvent,
      { type: 'tool_call', name: 'Read', callId: 'c1' } as AgentEvent,
      { type: 'message', text: 'reply' } as AgentEvent,
      { type: 'done', summary: 'ok' } as AgentEvent,
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('subagent_started')
    expect(frame).toContain('tool_call Read')
    expect(frame).toContain('reply')
    expect(frame).toContain('done')
  })
})
