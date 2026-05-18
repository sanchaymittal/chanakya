import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { AgentChip } from '../../../src/tui/ui/AgentChip.js'

describe('AgentChip', () => {
  it('renders @name when activeAgent set', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <AgentChip activeAgent="claude-code" />,
      { width: 40, height: 4 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('@claude-code')
  })

  it('renders nothing when activeAgent is null', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <AgentChip activeAgent={null} />,
      { width: 40, height: 4 },
    )
    await renderOnce()
    expect(captureCharFrame().trim()).toBe('')
  })
})
