import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { HintLine } from '../../../src/tui/ui/HintLine.js'

describe('HintLine', () => {
  it('renders panel hint when focus=panel', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="panel" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('Hints:')
    expect(frame).toContain('h history')
    expect(frame).toContain('Enter view')
    expect(frame).toContain('Esc chat')
  })

  it('renders adapter switcher hint when focus=switcher and switcherFocus=adapter', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="switcher" panelFocus="active" switcherFocus="adapter" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('m model')
    expect(frame).toContain('Esc chat')
  })

  it('renders model switcher hint when focus=switcher and switcherFocus=model', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="switcher" panelFocus="active" switcherFocus="model" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('a adapter')
    expect(frame).toContain('Esc chat')
  })

  it('renders history selector hint when panelFocus=history', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="panel" panelFocus="history" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('a active')
    expect(frame).toContain('Tab active')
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

  it('renders selector hint when focus=composer', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="composer" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('Hints:')
    expect(frame).not.toContain('scroll')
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
    expect(frame).toContain('stop all')
  })
})
