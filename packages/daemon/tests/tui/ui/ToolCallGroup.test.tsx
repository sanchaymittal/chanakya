import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ToolCallGroup } from '../../../src/tui/ui/ToolCallGroup.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

describe('ToolCallGroup', () => {
  it('renders tool_call w/o result as ● name with no └ line', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'a1' },
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('Read')
    expect(frame).not.toContain('└')
  })

  it('pairs tool_call + tool_result by callId as ● name + └ result', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'a1' },
      { type: 'tool_result', callId: 'a1' },
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('Read')
    expect(frame).toContain('└')
  })

  it('renders Skill special-case', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Skill', callId: 's1' },
      { type: 'tool_result', callId: 's1' },
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('Skill')
    expect(frame).toContain('●')
  })
})
