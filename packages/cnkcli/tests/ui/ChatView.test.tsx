import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ChatView } from '../../src/ui/ChatView.js'
import type { AgentEvent } from '../../src/render/types.js'

describe('ChatView', () => {
  it('renders LiveTail empty-state when no subagent selected', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={[]} subagentId={null} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents active')
  })

  it('renders LiveTail event summaries when subagent selected', async () => {
    const events = [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/tmp' },
      { type: 'thought', text: 'thinking about it' },
    ] as const as unknown as AgentEvent[]
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={events} subagentId="uuid-1" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('subagent_started')
    expect(frame).toContain('thought: thinking about it')
  })
})
