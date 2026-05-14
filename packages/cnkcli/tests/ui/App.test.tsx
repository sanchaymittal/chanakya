import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'

// Mutable state for per-test control of hook return values
let __mockRows: unknown[] = []
let __mockHistory: unknown[] = []

// Mock filesystem-touching hooks and state helpers so tests are hermetic
vi.mock('../../src/hooks/useSubagents.js', () => ({
  useSubagents: () => __mockRows,
}))
vi.mock('../../src/hooks/useTail.js', () => ({
  useTail: () => [],
}))
vi.mock('../../src/hooks/useHistory.js', () => ({
  useHistory: () => __mockHistory,
}))
vi.mock('../../src/state/active-agent.js', () => ({
  readActiveAgent: () => null,
  writeActiveAgent: vi.fn(),
}))
vi.mock('../../src/state/history.js', () => ({
  readHistory: () => [],
  appendHistory: vi.fn(),
}))
vi.mock('../../src/state/mode.js', () => ({
  readMode: () => 'chat',
  writeMode: vi.fn(),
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
    __mockRows = []
    __mockHistory = []
  })

  it('Composer pinned to last row + Statusline second-to-last (bottom-anchored)', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // Trim trailing newline that may result from opentui padding
    const lines = frame.trimEnd().split('\n')
    // Composer must be the last non-empty line (or last line, opentui pads)
    const composerLine = lines.findIndex((l) => l.includes('>'))
    // Row 2 of the 2-row Statusline has 'daemon ✓ · N active · [mode]'
    // Use findLastIndex because row 1 also contains the word 'daemon'
    const statuslineLine = lines.findLastIndex((l) => l.includes('daemon'))
    expect(composerLine).toBe(lines.length - 1)
    expect(statuslineLine).toBe(lines.length - 2)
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
      // Height bumped to 40: BannerHeader adds ~4 rows at top; at 24 rows the
      // modal content overlaps the header text in opentui's flex layout.
      { width: 120, height: 40 },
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

  it('App does NOT consume bare ↑/↓ — only Ctrl-N/Ctrl-P navigate subagents (broadcast fix)', async () => {
    // Regression: PR #420 review caught that App.tsx + Composer.tsx both handled
    // bare ↑/↓ → double-dispatch on every keypress when no modal open. App now
    // uses Ctrl-N/Ctrl-P; Composer keeps ↑/↓ for history cycle. This test
    // exercises bare ↑/↓ on the App level and asserts no AgentPicker opens
    // (the old wrong handler-set could plausibly mis-route).
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.pressKeys(['\x1B[A']) // bare ↑
      await mockInput.pressKeys(['\x1B[B']) // bare ↓
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('select adapter')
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

  it('log box renders above Statusline (not below Composer) when populated', async () => {
    // Submit a non-slash prompt with no active agent — triggers ctx.log('no active agent. Tab to pick one.')
    // readActiveAgent is mocked to return null in beforeEach mocks above.
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.typeText('hello world')
      await mockInput.pressKeys(['\r'])
    })
    // Allow async dispatch path / log state update to flush
    await new Promise((r) => setTimeout(r, 30))
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.trimEnd().split('\n')
    const logLine = lines.findIndex((l) => l.includes('no active agent'))
    // findLastIndex may not exist in all envs — use manual loop
    let composerLine = -1
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].includes('>')) {
        composerLine = i
        break
      }
    }
    expect(logLine).toBeGreaterThanOrEqual(0)   // log message is visible
    expect(logLine).toBeLessThan(composerLine)   // log renders ABOVE composer
  })

  it('Alt-2 switches to cockpit, Alt-1 returns to chat', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('[chat]')

    await act(async () => {
      await mockInput.pressKeys(['\x1B2'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('[cockpit]')

    await act(async () => {
      await mockInput.pressKeys(['\x1B1'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('[chat]')
  })

  it('Esc from Composer with rows → Panel focus (cursor disappears)', async () => {
    __mockRows = [{
      subagentId: '00000000-0000-4000-8000-000000000001',
      pid: 1,
      adapter: 'claude-code',
      startedAt: Date.now(),
      phase: 'thinking',
      wallSec: 0,
      ageSec: 0,
    }] as never
    __mockHistory = []
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 30 },
    )
    await renderOnce()
    // Composer focused: █ cursor visible
    expect(captureCharFrame()).toContain('█')
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    // Composer cursor gone (disabled) — focus shifted to panel
    expect(captureCharFrame()).not.toContain('█')
  })

  it('Esc from Composer with no rows → noop (still composer, cursor remains)', async () => {
    __mockRows = []
    __mockHistory = []
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 30 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('█')
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('█')  // still composer
  })
})

describe('App — claude-code visual clone integration', () => {
  it('renders BannerHeader at top w/ cnkcli name', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli')
  })
})
