import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'

// Mock filesystem-touching hooks and state helpers so tests are hermetic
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
    dispatch: vi.fn().mockResolvedValue('00000000-aaaa-bbbb-cccc-000000000000'),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaemonClient
}

describe('App composition (opentui)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders statusline + composer at bottom on first mount', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('cnk')
    expect(frame).toContain('daemon')
    expect(frame).toContain('>')
  })

  it('opens AgentPicker on Tab', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      mockInput.pressTab()
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('select adapter')
  })

  it('closes AgentPicker on Esc', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      mockInput.pressTab()
    })
    await renderOnce()
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('select adapter')
  })

  it('does NOT render a persistent Sidebar (structural fix)', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    expect(captureCharFrame()).not.toContain('active (')
  })

  it('closes help modal on Esc after /help opens it', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.typeText('/help')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('cnkcli — keybinds')
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('cnkcli — keybinds')
  })

  it('quits via /quit slash command', async () => {
    const daemon = fakeDaemon()
    const { renderOnce, mockInput } = await testRender(
      <App daemon={daemon} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.typeText('/quit')
      await mockInput.pressKeys(['\r'])
    })
    // /quit calls daemon.close() asynchronously — allow microtask flush
    await new Promise((r) => setTimeout(r, 20))
    expect(daemon.close).toHaveBeenCalled()
  })
})
