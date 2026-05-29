import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { AgentPicker } from '../../../src/tui/ui/AgentPicker.js'
import { ADAPTER_NAMES } from '../../../src/tui/daemon/adapters.js'

describe('AgentPicker (opentui)', () => {
  it('renders one row per adapter', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <AgentPicker selected={null} onSelect={vi.fn()} onCancel={vi.fn()} />,
      { width: 100, height: 40 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('ADAPTER')
    for (const name of ADAPTER_NAMES) {
      expect(frame).toContain(name)
    }
  })

  it('marks the currently active adapter with a filled bullet', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <AgentPicker selected="codex" onSelect={vi.fn()} onCancel={vi.fn()} />
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('● codex')
  })

  it('calls onSelect(name) when Enter pressed on highlighted row', async () => {
    const onSelect = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <AgentPicker selected={null} onSelect={onSelect} onCancel={vi.fn()} />
    )
    await renderOnce()
    await act(async () => {
      await mockInput.pressKeys(['\x1B[B'])  // Down
    })
    await act(async () => {
      await mockInput.pressKeys(['\r'])      // Enter
    })
    await renderOnce()
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(ADAPTER_NAMES[1])
  })

  it('calls onCancel when Escape pressed', async () => {
    const onCancel = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <AgentPicker selected={null} onSelect={vi.fn()} onCancel={onCancel} />
    )
    await renderOnce()
    await act(async () => {
      await mockInput.pressEscape()
      // opentui StdinParser buffers \x1B for 20ms to disambiguate CSI sequences;
      // wait past that timeout so escape dispatches as a keypress event.
      await new Promise((r) => setTimeout(r, 30))
    })
    await renderOnce()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
