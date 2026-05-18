import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { Statusline } from '../../../src/tui/ui/Statusline.js'
import type { SubRow } from '../../../src/tui/hooks/useSubagents.js'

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
  it('renders compact row: N active, daemon ✓, activeAgent, mode', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" mode="chat" uptimeSec={8} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('1 active')
    expect(frame).toContain('8s')
    expect(frame).toContain('daemon✓')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('[chat]')
  })

  it('renders selected adapter model when available', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[row]}
        selected={row}
        daemonOk={true}
        activeAgent="claude-code"
        activeModel="opus-4.7"
        mode="chat"
        uptimeSec={8}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('claude-code:opus-4.7')
  })

  it('does not combine active model with a differently selected adapter', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[row]}
        selected={{ ...row, adapter: 'claude-code' }}
        daemonOk={true}
        activeAgent="gemini"
        activeModel="gemini-2.5-flash"
        mode="chat"
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).not.toContain('claude-code:gemini-2.5-flash')
  })

  it('uses the selected row model when present', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[row]}
        selected={{ ...row, adapter: 'gemini', model: 'gemini-2.5-flash' }}
        daemonOk={true}
        activeAgent="claude-code"
        activeModel="claude-sonnet-4-6"
        mode="chat"
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('gemini:gemini-2.5-flash')
  })

  it('renders 0 active + daemon ✗ when daemonOk=false', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} mode="chat" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('0 active')
    expect(frame).toContain('daemon✗')
  })

  it('renders selected title and usage when available', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Statusline
        rows={[row]}
        selected={{ ...row, intent: 'Replace SQLite', tokensIn: 1000, tokensOut: 1300 }}
        daemonOk={true}
        activeAgent="claude-code"
        mode="chat"
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).toContain('Replace SQLite')
    expect(frame).toContain('Usage: 2.3k tok')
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

describe('Statusline — production compact row', () => {
  it('has repo + git branch + activeAgent + daemon + uptime + history + mode', async () => {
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
