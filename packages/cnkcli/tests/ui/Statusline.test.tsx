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
  tokensIn: 0,
  tokensOut: 0,
  tokensCached: 0,
}

describe('Statusline (opentui)', () => {
  it('renders aggregate row: N active, Σ wall, daemon ✓, activeAgent in row 1', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('1 active')
    expect(frame).toContain('8s')
    expect(frame).toContain('daemon ✓')
    expect(frame).toContain('claude-code')
  })

  it('renders 0 active + daemon ✗ when daemonOk=false', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('0 active')
    expect(frame).toContain('daemon ✗')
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

describe('Statusline — 2-row claude-code-style', () => {
  it('row 1 has cwd + git:(branch) + bun + activeAgent; row 2 has active count + history + mode', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
        mode="chat"
        historyCount={3}
        bunVersion="1.3.0"
        branch="main"
        uptimeSec={42}
      />,
      { width: 120, height: 6 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('git:(main)')
    expect(frame).toContain('bun 1.3.0')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('daemon')
    expect(frame).toContain('uptime')
    expect(frame).toContain('42s')
    expect(frame).toContain('3 history')
    expect(frame).toContain('[chat]')
  })

  it('shows git:(?) when branch prop is null', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <Statusline
        rows={[]} selected={null} daemonOk={true} activeAgent={null} mode="chat"
        historyCount={0} bunVersion="1.3.0" branch={null} uptimeSec={0}
      />,
      { width: 120, height: 6 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('git:(?)')
  })
})
