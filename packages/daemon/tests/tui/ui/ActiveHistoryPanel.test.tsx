import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ActiveHistoryPanel } from '../../../src/tui/ui/ActiveHistoryPanel.js'
import type { SubRow } from '../../../src/tui/hooks/useSubagents.js'
import type { HistoryRow } from '../../../src/tui/render/types.js'

const subRow = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-active-1',
  pid: 1234,
  adapter: 'claude-code',
  startedAt: Date.now() - 18_000,
  phase: 'thinking',
  wallSec: 18,
  ageSec: 1,
  tokensIn: 0,
  tokensOut: 0,
  tokensCached: 0,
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
      <ActiveHistoryPanel
        active={[]}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents')
  })

  it('renders only active rows by default', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a-1', adapter: 'claude-code' })]}
        history={[histRow({ subagentId: 'h-1', adapter: 'codex' })]}
        selectedActiveId={null}
        selectedHistoryId={null}
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).not.toContain('HISTORY')
    expect(frame).not.toContain('codex')
  })

  it('tracks active selection independently', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a' }), subRow({ subagentId: 'b', adapter: 'gemini' })]}
        history={[histRow({ subagentId: 'h', adapter: 'codex' })]}
        selectedActiveId="b"
        selectedHistoryId={null}
        panelFocus="active"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const lines = captureCharFrame().split('\n')
    const geminiLine = lines.find((line) => line.includes('gemini'))
    const claudeLine = lines.find((line) => line.includes('claude-code'))
    expect(geminiLine).toContain('●')
    expect(claudeLine).toContain('○')
  })

  it('tracks history selection independently', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a', adapter: 'claude-code' })]}
        history={[histRow({ subagentId: 'h1' }), histRow({ subagentId: 'h2', adapter: 'gemini' })]}
        selectedActiveId={null}
        selectedHistoryId="h2"
        panelFocus="history"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const lines = captureCharFrame().split('\n')
    const geminiLine = lines.find((line) => line.includes('gemini'))
    const codexLine = lines.find((line) => line.includes('codex'))
    expect(geminiLine).toContain('●')
    expect(codexLine).toContain('○')
  })

  it('history window scrolls to keep the selected history row visible', async () => {
    const history = Array.from({ length: 12 }, (_, i) => histRow({
      subagentId: `h${i}`,
      adapter: `agent-${i}`,
    }))
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[]}
        history={history}
        selectedActiveId={null}
        selectedHistoryId="h9"
        panelFocus="history"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('agent-9')
    expect(frame).not.toContain('agent-0')
  })

  it('shows more indicator when history has hidden rows', async () => {
    const history = Array.from({ length: 8 }, (_, i) => histRow({
      subagentId: `h${i}`,
      adapter: `agent-${i}`,
    }))
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[]}
        history={history}
        selectedActiveId={null}
        selectedHistoryId="h0"
        panelFocus="history"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('… +2 more')
  })

  it('groups history rows by day and shows parent session context', async () => {
    const history = [
      histRow({
        subagentId: 'h-today',
        adapter: 'gemini',
        intent: 'audit cnkcli focus',
        lastEventTs: new Date().toISOString(),
        parentContext: { harness: 'codex', sessionId: 'parent-session-123456' },
      }),
      histRow({
        subagentId: 'h-yesterday',
        adapter: 'mock',
        intent: 'older task',
        lastEventTs: new Date(Date.now() - 86_400_000).toISOString(),
      }),
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[]}
        history={history}
        selectedActiveId={null}
        selectedHistoryId="h-today"
        panelFocus="history"
      />,
      { width: 140, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('today')
    expect(frame).toContain('yesterday')
    expect(frame).toContain('audit cnkcli focus')
    expect(frame).toContain('parent:parent-s')
  })

  it('does not show history beside active on narrow terminals', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a', adapter: 'active-agent' })]}
        history={[histRow({ subagentId: 'h', adapter: 'history-agent' })]}
        selectedActiveId="a"
        selectedHistoryId="h"
        panelFocus="active"
      />,
      { width: 36, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('active-agent')
    expect(frame).not.toContain('history-agent')
    expect(frame).not.toContain('HISTORY')
  })

  it('renders intent text when there is enough width', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={rows}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('review pr 422')
  })

  it('truncates long row content on narrow terminals', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={rows}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        panelFocus={null}
      />,
      { width: 36, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).not.toContain('review pr 422')
  })

  it('renders running fallback when an active row has no intent', async () => {
    const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: undefined })]
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={rows}
        history={[]}
        selectedActiveId={null}
        selectedHistoryId={null}
        panelFocus={null}
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const claudeLine = captureCharFrame().split('\n').find((line) => line.includes('claude-code'))
    expect(claudeLine).toContain('Running')
  })
})

describe('ActiveHistoryPanel — markers + tokens', () => {
  it('selected row shows ● bullet, unselected ○', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'a-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 500, tokensOut: 200, tokensCached: 0 },
          { subagentId: 'a-2', adapter: 'codex', phase: 'tool', intent: 'bar', wallSec: 5, ageSec: 0, pid: 2, startedAt: 0, tokensIn: 1000, tokensOut: 300, tokensCached: 0 },
        ] as SubRow[]}
        history={[]}
        selectedActiveId="a-1"
        selectedHistoryId={null}
        panelFocus="active"
      />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('○')
  })

  it('renders tokens column for active rows', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'x-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 1500, tokensOut: 800, tokensCached: 0 },
        ] as SubRow[]}
        history={[]}
        selectedActiveId="x-1"
        selectedHistoryId={null}
        panelFocus="active"
      />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('2.3k')
  })
})
