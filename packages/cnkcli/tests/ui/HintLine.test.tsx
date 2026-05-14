import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { HintLine } from '../../src/ui/HintLine.js'

describe('HintLine', () => {
  it('renders panel hint when focus=panel', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="panel" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('nav')
    expect(frame).toContain('panel')
    expect(frame).toContain('detail')
    expect(frame).toContain('Esc')
  })

  it('renders modal hint when focus=modal', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="modal" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('scroll')
    expect(frame).toContain('top')
    expect(frame).toContain('Esc close')
  })

  it('renders nothing when focus=composer', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="composer" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).not.toContain('nav')
    expect(frame).not.toContain('scroll')
    // Esc could legitimately appear elsewhere; check for the "Esc close" / "back" patterns specifically
    expect(frame).not.toContain('Esc back')
    expect(frame).not.toContain('Esc close')
  })
})

describe('HintLine — extended keymap', () => {
  it('panel focus shows x cancel + ctrl+x ctrl+k cancel-all', async () => {
    const { renderOnce, captureCharFrame } = await testRender(
      <HintLine focus="panel" panelFocus="active" />,
      { width: 120, height: 4 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('x')
    expect(frame).toContain('ctrl+x ctrl+k')
  })
})
