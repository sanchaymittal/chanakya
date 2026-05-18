import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { CockpitView } from '../../../src/tui/ui/CockpitView.js'
import type { SubRow } from '../../../src/tui/hooks/useSubagents.js'

const row = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-1',
  pid: 1234,
  adapter: 'claude-code',
  startedAt: Date.now() - 18_000,
  phase: 'running',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
} as SubRow)

describe('CockpitView', () => {
  it('renders table + drill-down LiveTail of selected', async () => {
    const rows = [row({ subagentId: 'a', adapter: 'claude-code' })]
    const events = [
      { type: 'tool_call', name: 'ls', callId: 'c1' },
    ] as const
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitView rows={rows} selectedIdx={0} events={events as never} />,
      { width: 120, height: 15 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')   // table row
    expect(frame).toContain('●')             // drill-down LiveTail via ToolCallGroup
    expect(frame).toContain('ls')            // tool name visible
  })

  it('LiveTail shows empty state when no rows', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitView rows={[]} selectedIdx={0} events={[]} />,
      { width: 120, height: 15 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('no subagents')  // CockpitTable empty state
  })
})
