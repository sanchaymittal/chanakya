import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'
import type { AgentEvent } from '../../src/render/types.js'

// Module-level mock state — mutated between tests so Bug 2 repro can inject
// populated rows + events without breaking the first (empty-state) test.
let __mockRows: SubRow[] = []
let __mockEvents: AgentEvent[] = []
let __mockActiveAgent: string | null = null

// Isolate from real ~/.cnk filesystem
vi.mock('../../src/hooks/useSubagents.js', () => ({
  useSubagents: () => __mockRows,
}))
vi.mock('../../src/hooks/useTail.js', () => ({
  useTail: () => __mockEvents,
}))
vi.mock('../../src/state/active-agent.js', () => ({
  readActiveAgent: () => __mockActiveAgent,
  writeActiveAgent: vi.fn(),
}))
vi.mock('../../src/state/history.js', () => ({
  readHistory: () => [],
  appendHistory: vi.fn(),
}))

beforeEach(() => {
  // Reset to empty-state defaults so tests are independent.
  __mockRows = []
  __mockEvents = []
  __mockActiveAgent = null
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

  it('Bug 2 repro: Composer stays pinned to last row after dispatch grows LiveTail', { timeout: 15000 }, async () => {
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

    // Composer must be at the very last non-empty line (bottom-anchor invariant).
    // We find the last line containing '>' which is the Composer prompt marker.
    const composerLine = lines.findLastIndex((l) => l.includes('>'))
    expect(composerLine).toBeGreaterThan(-1) // guard: composer rendered

    // Statusline contains 'daemon' — it must appear above the Composer.
    const statusLine = lines.findLastIndex((l) => l.includes('daemon'))
    expect(statusLine).toBeGreaterThan(-1)
    expect(statusLine).toBeLessThan(composerLine)

    // LiveTail content is visible above statusline.
    expect(frame).toContain('thought one')

    // Active agent label is carried into Composer / Statusline.
    expect(frame).toContain('claude-code')

    // No other content appears BELOW the Composer row (Bug 2: content pushed below bottom).
    const linesAfterComposer = lines.slice(composerLine + 1).filter((l) => l.trim().length > 0)
    expect(linesAfterComposer).toHaveLength(0)
  })
})
