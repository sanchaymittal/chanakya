import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ActiveHistoryPanel } from '../../src/ui/ActiveHistoryPanel.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'
import type { HistoryRow } from '../../src/render/types.js'

const subRow = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-active-1',
  pid: 1234,
  adapter: 'claude-code',
  startedAt: Date.now() - 18_000,
  phase: 'thinking',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
} as SubRow)

const histRow = (overrides: Partial<HistoryRow> = {}): HistoryRow => ({
  subagentId: 'uuid-hist-1',
  adapter: 'codex',
  phase: 'done',
  startedAt: Date.now() - 3_600_000,
  lastEventTs: new Date(Date.now() - 3_600_000).toISOString(),
  wallSec: 30,
  ...overrides,
})

describe('ActiveHistoryPanel', () => {
  it('renders empty-state when no active and no history', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[]} history={[]} selectedId={null} panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents')
  })

  it('renders ACTIVE header + active row', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[subRow()]} history={[]} selectedId={null} panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('ACTIVE')
    expect(frame).toContain('claude-code')
  })

  it('renders HISTORY header + history row', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[]} history={[histRow()]} selectedId={null} panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('HISTORY')
    expect(frame).toContain('codex')
    expect(frame).toContain('done')
  })

  it('● marker tracks selectedId in active section', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a' }), subRow({ subagentId: 'b', adapter: 'gemini' })]}
        history={[]}
        selectedId="b"
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const geminiLine = lines.find((l) => l.includes('gemini'))
    expect(geminiLine).toBeDefined()
    expect(geminiLine).toContain('●')
    const claudeLine = lines.find((l) => l.includes('claude-code'))
    expect(claudeLine).toBeDefined()
    expect(claudeLine).not.toContain('●')
  })

  it('● marker tracks selectedId in history section', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[]}
        history={[histRow({ subagentId: 'h1' }), histRow({ subagentId: 'h2', adapter: 'gemini' })]}
        selectedId="h2"
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const lines = captureCharFrame().split('\n')
    const geminiLine = lines.find((l) => l.includes('gemini'))
    expect(geminiLine).toContain('●')
  })

  it('history window scrolls to keep selected visible', async () => {
    const history = Array.from({ length: 12 }, (_, i) => histRow({
      subagentId: `h${i}`,
      adapter: `agent-${i}`,
    }))
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[]} history={history} selectedId="h9" panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('agent-9')
    expect(frame).not.toContain('agent-0')
  })

  it('renders intent column when row.intent is set and width >= 100', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('review pr 422')
  })

  it('drops intent column when width < 100', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
      { width: 60, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).not.toContain('review pr 422')
  })

  it('renders "?" for active row with no intent (width >= 100)', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code' })]  // no intent
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const claudeLine = frame.split('\n').find((l) => l.includes('claude-code'))
    expect(claudeLine).toBeDefined()
    expect(claudeLine).toContain('?')
  })
})

describe('ActiveHistoryPanel — markers + tokens', () => {
  it('selected row shows ● bullet, unselected ○', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'a-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 500, tokensOut: 200, tokensCached: 0 },
          { subagentId: 'a-2', adapter: 'codex',  phase: 'tool', intent: 'bar', wallSec: 5, ageSec: 0, pid: 2, startedAt: 0, tokensIn: 1000, tokensOut: 300, tokensCached: 0 },
        ]}
        history={[]}
        selectedId="a-1"
      />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('○')
  })

  it('renders tokens column for active row', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'x-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 1500, tokensOut: 800, tokensCached: 0 },
        ]}
        history={[]}
        selectedId="x-1"
      />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toMatch(/↓\s?2\.3k/)
  })
})
