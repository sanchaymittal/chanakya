import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { LiveTail } from '../../../src/tui/ui/LiveTail.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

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
    // tool_call now rendered via ToolCallGroup (● + └), not flat text
    expect(frame).toContain('●')
    expect(frame).toContain('Read')
    expect(frame).toContain('reply')
    expect(frame).toContain('done')
  })
})

describe('LiveTail — claude-code-style rendering', () => {
  it('renders tool_call + tool_result as ● + └ via ToolCallGroup', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'r-1' },
      { type: 'tool_result', callId: 'r-1' },
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('└')
    expect(frame).toContain('Read')
  })

  it('renders markdown header in message', async () => {
    const events: AgentEvent[] = [
      { type: 'message', text: '# Section Title' },
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('Section Title')
  })

  it('renders numbered list item in message', async () => {
    const events: AgentEvent[] = [
      { type: 'message', text: '1. First\\n2. Second' },
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('First')
    expect(frame).toContain('Second')
  })

  it('renders a long message with wrapping', async () => {
    const longText = 'This is a very long message that should wrap to multiple lines when the terminal width is narrow enough. It contains many words and characters to ensure that the wrapping logic is correctly applied and that no content is clipped horizontally.'
    const events: AgentEvent[] = [
      { type: 'message', text: longText },
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 40, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // The actual wrapping might differ based on opentui's rendering engine,
    // but the full text should be present and not on a single line.
    expect(frame).toContain(longText.slice(0, 30)) // Check for the start of the text
    expect(frame).toContain("horizontally.") // Check for a distinct part of the end
    expect(frame.split('\n').length).toBeGreaterThan(1) // Ensure it spans multiple lines
    expect(frame).not.toContain(longText) // Should not contain the full text on one line
  })
})
