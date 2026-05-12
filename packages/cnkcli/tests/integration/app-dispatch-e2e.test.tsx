import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'

// Isolate from real ~/.cnk filesystem
vi.mock('../../src/hooks/useSubagents.js', () => ({
  useSubagents: () => [],
}))
vi.mock('../../src/hooks/useTail.js', () => ({
  useTail: () => [],
}))
vi.mock('../../src/state/active-agent.js', () => ({
  readActiveAgent: () => null,
  writeActiveAgent: vi.fn(),
}))
vi.mock('../../src/state/history.js', () => ({
  readHistory: () => [],
  appendHistory: vi.fn(),
}))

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
})
