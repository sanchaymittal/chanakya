import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { CockpitTable } from '../../../src/tui/ui/CockpitTable.js'
import type { SubRow } from '../../../src/tui/hooks/useSubagents.js'

const row = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-1',
  adapter: 'claude-code',
  pid: 1234,
  startedAt: Date.now() - 18_000,
  phase: 'init',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
} as SubRow)

describe('CockpitTable', () => {
  it('renders header row + each subagent on its own line', async () => {
    const rows = [
      row({ subagentId: 'a', adapter: 'claude-code' }),
      row({ subagentId: 'b', adapter: 'codex' }),
      row({ subagentId: 'c', adapter: 'gemini' }),
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={rows} selectedIdx={0} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('ADAPTER')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('codex')
    expect(frame).toContain('gemini')
  })

  it('renders empty-state message when rows=[]', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={[]} selectedIdx={0} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents')
  })

  it('marks selected row with ▸', async () => {
    const rows = [
      row({ subagentId: 'a', adapter: 'claude-code' }),
      row({ subagentId: 'b', adapter: 'codex' }),
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={rows} selectedIdx={1} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const codexLine = lines.find((l) => l.includes('codex'))
    expect(codexLine).toBeDefined()
    expect(codexLine).toContain('▸')
  })
})
