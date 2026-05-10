import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Statusline } from '../../src/ui/Statusline.js'

describe('Statusline', () => {
  it('renders aggregate row with daemon ok + active agent', () => {
    const { lastFrame } = render(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
      />,
    )
    const out = lastFrame() ?? ''
    expect(out).toMatch(/cnk/)
    expect(out).toMatch(/0 active/)
    expect(out).toMatch(/active=claude-code/)
  })

  it('shows red bar when daemon down', () => {
    const { lastFrame } = render(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} />,
    )
    expect(lastFrame()).toMatch(/daemon.*down/i)
  })
})
