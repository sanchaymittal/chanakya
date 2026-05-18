import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { ModelPicker } from '../../../src/tui/ui/ModelPicker.js'

describe('ModelPicker (opentui)', () => {
  it('renders adapter-scoped model list', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <ModelPicker adapter="gemini" selectedModel="gemini-2.5-flash" onSelect={vi.fn()} onCancel={vi.fn()} />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('MODEL — gemini')
    expect(frame).toContain('gemini-2.5-flash')
    expect(frame).toContain('current')
  })

  it('calls onSelect on Enter', async () => {
    const onSelect = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <ModelPicker adapter="gemini" selectedModel="gemini-2.5-flash" onSelect={onSelect} onCancel={vi.fn()} />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.pressKeys(['\r'])
    })
    expect(onSelect).toHaveBeenCalled()
  })

  it('calls onCancel on Escape', async () => {
    const onCancel = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <ModelPicker adapter="gemini" selectedModel="gemini-2.5-flash" onSelect={vi.fn()} onCancel={onCancel} />,
      { width: 120, height: 16 },
    )
    await renderOnce()
    await act(async () => {
      await mockInput.pressEscape()
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
