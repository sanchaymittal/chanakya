import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../../src/tui/ui/App.js'
import type { DaemonClient } from '../../../src/tui/daemon/client.js'
import type { SubRow } from '../../../src/tui/hooks/useSubagents.js'
import type { AgentEvent, HistoryRow } from '../../../src/tui/render/types.js'

// Module-level mock state — mutated between tests so Bug 2 repro can inject
// populated rows + events without breaking the first (empty-state) test.
let __mockRows: SubRow[] = []
let __mockEvents: AgentEvent[] = []
let __mockActiveAgent: string | null = null
let __mockHistory: HistoryRow[] = []
const __mockModels = new Map<string, string>()

// Isolate from real ~/.cnk filesystem
vi.mock('../../../src/tui/hooks/useSubagents.js', () => ({
  useSubagents: () => __mockRows,
}))
vi.mock('../../../src/tui/hooks/useTail.js', () => ({
  useTail: () => __mockEvents,
}))
vi.mock('../../../src/tui/hooks/useHistory.js', () => ({
  useHistory: () => __mockHistory,
}))
vi.mock('../../../src/tui/state/active-agent.js', () => ({
  readActiveAgent: () => __mockActiveAgent,
  writeActiveAgent: vi.fn(),
  readActiveModel: (adapter: string) => __mockModels.get(adapter) ?? null,
  writeActiveModel: vi.fn((adapter: string, model: string) => {
    __mockModels.set(adapter, model)
  }),
}))
vi.mock('../../../src/tui/state/history.js', () => ({
  readHistory: () => [],
  appendHistory: vi.fn(),
}))

beforeEach(() => {
  // Reset to empty-state defaults so tests are independent.
  __mockRows = []
  __mockEvents = []
  __mockActiveAgent = null
  __mockHistory = []
  __mockModels.clear()
})

function fakeDaemon(): DaemonClient {
  return {
    dispatch: vi.fn().mockResolvedValue('11111111-2222-3333-4444-555555555555'),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaemonClient
}

describe('App e2e via opentui test renderer', () => {
  it('typing a non-slash prompt with active-agent set dispatches + logs the id', { timeout: 15000 }, async () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const daemon = fakeDaemon()
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={daemon} />,
      { width: 120, height: 24 },
    )
    await renderOnce()

    // Open agent picker via Tab, pick claude-code (row 0) via Enter.
    await act(async () => {
      mockInput.pressTab()
    })
    await renderOnce()
    await act(async () => {
      mockInput.pressEnter()
    })
    await renderOnce()

    // Type a non-slash prompt, submit.
    await act(async () => {
      await mockInput.typeText('hello world')
      mockInput.pressEnter()
    })
    // Allow async dispatch promise to settle.
    await new Promise((r) => setTimeout(r, 50))
    await renderOnce()

    expect(daemon.dispatch).toHaveBeenCalledTimes(1)
    expect(captureCharFrame()).toContain('dispatched 11111111')
    expect(consoleErr).not.toHaveBeenCalled()
    consoleErr.mockRestore()
  })

  it('Composer stays directly under LiveTail after dispatch grows the chat area', { timeout: 15000 }, async () => {
    // Simulate post-dispatch state: one running subagent + three thought events
    // expanding LiveTail. Before the bottom-anchor fix the layout would push
    // the Composer off the bottom as LiveTail grew.
    __mockRows = [
      {
        subagentId: 'uuid-1',
        pid: 1234,
        adapter: 'claude-code',
        startedAt: Date.now() - 5000,
        phase: 'thinking',
        wallSec: 5,
        ageSec: 1,
      },
    ]
    __mockEvents = [
      { type: 'thought', text: 'thought one' },
      { type: 'thought', text: 'thought two' },
      { type: 'thought', text: 'thought three' },
    ] as AgentEvent[]
    __mockActiveAgent = 'claude-code'

    const daemon = fakeDaemon()
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={daemon} />,
      { width: 120, height: 24 },
    )
    await renderOnce()

    const frame = captureCharFrame()
    const lines = frame.split('\n')

    // Composer is directly under chat output; statusline and selector sit below it.
    const composerLine = lines.findLastIndex((l) => l.includes('>'))
    expect(composerLine).toBeGreaterThan(-1) // guard: composer rendered

    // Statusline contains 'daemon' — it must appear below the Composer.
    const statusLine = lines.findLastIndex((l) => l.includes('daemon'))
    expect(statusLine).toBeGreaterThan(-1)
    expect(statusLine).toBeGreaterThan(composerLine)

    const panelLine = lines.findIndex((l) => l.includes('● claude-code'))
    expect(panelLine).toBeGreaterThan(statusLine)

    // LiveTail content is visible above statusline.
    expect(frame).toContain('thought one')

    // Active agent label is carried into Composer / Statusline.
    expect(frame).toContain('claude-code')

    // Composer remains above the status/panel area instead of being pushed out by LiveTail growth.
    const thoughtLine = lines.findIndex((l) => l.includes('thought one'))
    expect(thoughtLine).toBeLessThan(composerLine)
  })

  it('selectedId persists when selected subagent moves active→history', { timeout: 15000 }, async () => {
    const idA = '00000000-0000-4000-8000-aaaaaaaaaaaa'
    // Initial state: one active subagent.
    __mockRows = [{
      subagentId: idA,
      pid: 1234,
      adapter: 'claude-code',
      startedAt: Date.now() - 5000,
      phase: 'thinking',
      wallSec: 5,
      ageSec: 1,
    }] as never
    __mockHistory = []
    __mockActiveAgent = 'claude-code'

    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 30 },
    )
    await renderOnce()

    // Select the active row via Ctrl-N.
    await act(async () => {
      await mockInput.pressKey('n', { ctrl: true })
    })
    await renderOnce()
    const frame1 = captureCharFrame()
    expect(frame1).toContain('●')  // selection marker visible

    // Simulate subagent finishing: move from active to history.
    __mockRows = []
    __mockHistory = [{
      subagentId: idA,
      adapter: 'claude-code',
      phase: 'done',
      startedAt: Date.now() - 30_000,
      lastEventTs: new Date(Date.now() - 1000).toISOString(),
      wallSec: 29,
    }] as never

    // Force re-render so React picks up the new mocked values.
    // Tab opens AgentPicker (modal state change), Esc closes it.
    await act(async () => {
      mockInput.pressTab()
    })
    await renderOnce()
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))  // opentui Esc parser delay
    })
    await renderOnce()

    // Selected id should still be idA, but history remains collapsed until opened.
    await act(async () => {
      mockInput.pressArrow('down')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    await act(async () => {
      await mockInput.pressKeys(['h'])
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()

    // Now the same id is marked in the history selector.
    const frame2 = captureCharFrame()
    const lines = frame2.split('\n')
    const historyHeaderIdx = lines.findIndex((l) => l.includes('HISTORY'))
    const markerIdx = lines.findIndex((l) => l.includes('●'))
    expect(historyHeaderIdx).toBeGreaterThanOrEqual(0)
    expect(markerIdx).toBeGreaterThan(historyHeaderIdx)
  })

  it('full focus flow: Composer → Active → History → History preview → Esc History → Esc Composer', { timeout: 15000 }, async () => {
    __mockRows = [{
      subagentId: '00000000-0000-4000-8000-000000000001',
      pid: 1,
      adapter: 'claude-code',
      startedAt: Date.now(),
      phase: 'thinking',
      wallSec: 0,
      ageSec: 0,
      intent: 'review pr',
    }] as never
    __mockHistory = [{
      subagentId: '00000000-0000-4000-8000-0000000000h1',
      adapter: 'gemini',
      phase: 'error',
      startedAt: Date.now() - 120_000,
      lastEventTs: new Date(Date.now() - 60_000).toISOString(),
      wallSec: 60,
      intent: 'history item',
    }] as never
    __mockEvents = [
      { type: 'message', text: 'history preview body' },
    ] as never
    __mockActiveAgent = 'claude-code'

    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 30 },
    )
    await renderOnce()

    // 1. Composer focused — cursor visible
    expect(captureCharFrame()).toContain('█')

    // 2. Down → Panel
    await act(async () => {
      mockInput.pressArrow('down')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    const f1 = captureCharFrame()
    expect(f1).toContain('[active]')
    expect(f1).not.toContain('█')

    // 3. h → History selector
    await act(async () => {
      await mockInput.pressKeys(['h'])
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('[history]')
    expect(captureCharFrame()).toContain('HISTORY')

    // 4. Enter → main-pane history preview
    await act(async () => {
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    const f2 = captureCharFrame()
    expect(f2).toContain('history preview body')

    // 5. Esc → back to History selector
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('[history]')
    expect(captureCharFrame()).toContain('HISTORY')
    expect(captureCharFrame()).not.toContain('history session')

    // 6. Esc → back to Composer/chat input
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('█')  // cursor back
  })
})
