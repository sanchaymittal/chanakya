import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { TailPane } from '../../src/ui/TailPane.js'

describe('TailPane', () => {
  it('renders empty state when no subagent selected', () => {
    const { lastFrame } = render(<TailPane events={[]} subagentId={null} />)
    expect(lastFrame()).toMatch(/select a subagent/i)
  })

  it('renders one line per event newest-at-bottom', () => {
    const events = [
      { type: 'subagent_started' as const, agent: 'codex', cwd: '/x' },
      { type: 'thought' as const, text: 'thinking about it' },
      { type: 'tool_call' as const, name: 'Read', callId: 'c1' },
    ]
    const { lastFrame } = render(<TailPane events={events} subagentId="abc" />)
    const out = lastFrame() ?? ''
    expect(out).toMatch(/subagent_started/)
    expect(out).toMatch(/thought/)
    expect(out).toMatch(/Read/)
  })
})
