import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { App } from '../../../src/tui/ui/App.js'
import type { DaemonClient } from '../../../src/tui/daemon/client.js'

// Mutable state for per-test control of hook return values
let __mockRows: unknown[] = []
let __mockHistory: unknown[] = []
let __mockTailEvents: unknown[] = []
let __mockActiveAgent: string | null = null
const __mockModels = new Map<string, string>()

// Mock filesystem-touching hooks and state helpers so tests are hermetic
vi.mock('../../../src/tui/hooks/useSubagents.js', () => ({
  useSubagents: () => __mockRows,
}))
vi.mock('../../../src/tui/hooks/useTail.js', () => ({
  useTail: () => __mockTailEvents,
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
vi.mock('../../../src/tui/state/mode.js', () => ({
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
    __mockTailEvents = []
    __mockActiveAgent = null
    __mockModels.clear()
  })

  it('places composer under chat, then statusline above the active/history panel', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 80 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // Trim trailing newline that may result from opentui padding
    const lines = frame.trimEnd().split('\n')
    const composerLine = lines.findIndex((l) => l.includes('>'))
    const statuslineLine = lines.findLastIndex((l) => l.includes('daemon'))
    const panelLine = lines.findIndex((l) => l.includes('dispatch one to begin') || l.includes('(none running)'))
    expect(composerLine).toBeGreaterThanOrEqual(0)
    expect(statuslineLine).toBeGreaterThanOrEqual(0)
    expect(statuslineLine).toBeGreaterThan(composerLine)
    expect(panelLine).toBeGreaterThan(statuslineLine)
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
    expect(captureCharFrame()).toContain('ADAPTER')
  })

  it('opens ModelPicker on m and selected model appears in composer/statusline', async () => {
    __mockActiveAgent = 'gemini'
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 160, height: 30 },
    )
    await renderOnce()

    expect(captureCharFrame()).toContain('@gemini/gemini-2.5-flash')
    expect(captureCharFrame()).toContain('gemini:gemini-2.5-flash')

    await act(async () => {
      mockInput.pressKey('m')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()

    expect(captureCharFrame()).toContain('MODEL — gemini')
    expect(captureCharFrame()).toContain('gemini-2.5-flash')
  })

  it('opens Adapter switcher on Shift+A', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    await act(async () => {
      mockInput.pressKey('a', { shift: true })
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('ADAPTER')
  })

  it('/model changes the active adapter model used for dispatch', async () => {
    __mockActiveAgent = 'gemini'
    const daemon = fakeDaemon()
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={daemon} />,
      { width: 180, height: 30 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/model gemini-3.5-flash')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('model for gemini: gemini-3.5-flash')
    expect(captureCharFrame()).toContain('@gemini/gemini-3.5-flash')

    await act(async () => {
      await mockInput.typeText('use selected model')
      await mockInput.pressKeys(['\r'])
    })
    await new Promise((r) => setTimeout(r, 30))
    await renderOnce()

    expect(daemon.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'gemini',
      intent: 'use selected model',
      model: 'gemini-3.5-flash',
    }))
  })

  it('/cockpit switches to cockpit mode and /chat returns to chat', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 160, height: 30 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/cockpit')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('cockpit')

    await act(async () => {
      await mockInput.typeText('/chat')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('cockpit')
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
    expect(captureCharFrame()).not.toContain('ADAPTER')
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
    expect(captureCharFrame()).toContain('/help')
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('/help')
  })

  it('shows slash suggestions while typing a slash command', async () => {
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 40 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.typeText('/a')
    })
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('slash suggestions')
    expect(frame).toContain('/adapter · open adapter switcher')
    expect(frame).toContain('/adapter [name]')
  })

  it('bare arrow keys do not mis-route into AgentPicker', async () => {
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
    expect(captureCharFrame()).not.toContain('ADAPTER')
  })

  it('/adapter opens the adapter switcher and /model opens the model switcher', async () => {
    __mockActiveAgent = 'gemini'
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 160, height: 30 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/adapter')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('ADAPTER')

    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/model')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('MODEL — gemini')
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

  it('log box renders as chat output above Composer when populated', async () => {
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

  it('Down from composer with rows enters panel focus on active', async () => {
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
      { width: 120, height: 40 },
    )
    await renderOnce()
    await act(async () => {
      mockInput.pressArrow('down')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).not.toContain('█')
    expect(frame).toContain('Pondering…')
    expect(frame).toContain('claude-code')
  })

  it('panel navigation defaults to active, h opens history, and Esc returns to composer', async () => {
    __mockRows = [{
      subagentId: '00000000-0000-4000-8000-0000000000a1',
      pid: 1,
      adapter: 'agent-a',
      startedAt: Date.now(),
      phase: 'thinking',
      wallSec: 4,
      ageSec: 0,
      intent: 'active row',
    }] as never
    __mockHistory = [{
      subagentId: '00000000-0000-4000-8000-0000000000h1',
      adapter: 'agent-h',
      phase: 'done',
      startedAt: Date.now() - 30_000,
      lastEventTs: new Date(Date.now() - 5_000).toISOString(),
      wallSec: 25,
      intent: 'history row',
    }] as never
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 40 },
    )
    await renderOnce()

    await act(async () => {
      mockInput.pressArrow('down')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).not.toContain('█')

    await act(async () => {
      await mockInput.pressKeys(['h'])
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('Waiting for agent events…')

    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('>')
  })

  it('Enter on history panel opens the scrollable history view and hides selector chrome', async () => {
    __mockRows = [{
      subagentId: '00000000-0000-4000-8000-0000000000a1',
      pid: 1,
      adapter: 'agent-a',
      startedAt: Date.now(),
      phase: 'thinking',
      wallSec: 4,
      ageSec: 0,
      intent: 'active row',
    }] as never
    __mockHistory = [{
      subagentId: '00000000-0000-4000-8000-0000000000h1',
      adapter: 'agent-h',
      phase: 'done',
      startedAt: Date.now() - 30_000,
      lastEventTs: new Date(Date.now() - 5_000).toISOString(),
      wallSec: 25,
      intent: 'history row',
    }] as never
    __mockTailEvents = [
      { type: 'message', text: 'history preview body' },
    ] as never
    const { renderOnce, captureCharFrame, mockInput } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 30 },
    )
    await renderOnce()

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

    await act(async () => {
      await mockInput.pressKeys(['\r'])
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()

    const frame = captureCharFrame()
    expect(frame).toContain('history preview body')
    expect(frame).not.toContain('HISTORY')
    expect(frame).not.toContain('Reasoning…')
  })

  it('scrolls history text without moving to another history session', async () => {
    __mockHistory = [
      {
        subagentId: '00000000-0000-4000-8000-0000000000h1',
        adapter: 'agent-h1',
        phase: 'done',
        startedAt: Date.now() - 30_000,
        lastEventTs: new Date(Date.now() - 5_000).toISOString(),
        wallSec: 25,
        intent: 'history row one',
      },
      {
        subagentId: '00000000-0000-4000-8000-0000000000h2',
        adapter: 'agent-h2',
        phase: 'done',
        startedAt: Date.now() - 20_000,
        lastEventTs: new Date(Date.now() - 4_000).toISOString(),
        wallSec: 16,
        intent: 'history row two',
      },
    ] as never
    __mockTailEvents = Array.from({ length: 24 }, (_, index) => ({
      type: 'message',
      text: `history text ${index + 1}`,
    })) as never
    const { renderOnce, captureCharFrame, mockInput, mockMouse } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 24 },
    )
    await renderOnce()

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

    await act(async () => {
      await mockInput.pressKeys(['\r'])
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    const before = captureCharFrame()
    expect(before).toContain('history text 24')
    const beforeStatusLine = before.trimEnd().split('\n').findLastIndex((l) => l.includes('daemon'))

    await act(async () => {
      await mockMouse.scroll(12, 6, 'down')
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()

    const frame = captureCharFrame()
    const afterStatusLine = frame.trimEnd().split('\n').findLastIndex((l) => l.includes('daemon'))
    expect(frame).not.toContain('history text 18')
    expect(frame).toContain('history text 24')
    expect(afterStatusLine).toBe(beforeStatusLine)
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
