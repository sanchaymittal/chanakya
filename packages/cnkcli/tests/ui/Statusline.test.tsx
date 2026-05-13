import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { Statusline } from '../../src/ui/Statusline.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'

const row: SubRow = {
  subagentId: '1597e6d4-0718-4968-9f27-e19197bf9845',
  adapter: 'claude-code',
  pid: 1234,
  startedAt: Date.now() - 8000,
  phase: 'thinking',
  wallSec: 8,
  ageSec: 1,
}

describe('Statusline (opentui)', () => {
  it('renders aggregate row: N active, Σ wall, daemon✓, active=<agent>', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('1 active')
    expect(frame).toContain('8s')
    expect(frame).toContain('daemon✓')
    expect(frame).toContain('active=claude-code')
  })

  it('renders 0 active + daemon✗ when daemonOk=false', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('0 active')
    expect(frame).toContain('daemon✗')
    expect(frame).toContain('active=(none)')
  })

  it('renders selected detail row: short-id, adapter, phase glyph, wall', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('1597')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('8s')
  })

  it('renders [chat] when mode=chat', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[]} selected={null} daemonOk={true} activeAgent={null} mode="chat" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('[chat]')
  })

  it('renders [cockpit] when mode=cockpit', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[]} selected={null} daemonOk={true} activeAgent={null} mode="cockpit" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('[cockpit]')
  })

  it('renders · N history when historyCount > 0 and width permits', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
        mode="chat"
        historyCount={7}
      />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('7 history')
  })

  it('drops · N history segment on narrow terminals', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
        mode="chat"
        historyCount={7}
      />,
      { width: 60, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).not.toContain('7 history')
  })
})
