import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { BannerHeader } from '../../src/ui/BannerHeader.js'

describe('BannerHeader', () => {
  it('renders cnkcli name + version + cwd at 120 cols', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <BannerHeader version="1.2.3" bunVersion="1.3.0" adapters={['claude','codex']} cwd="/Users/me/proj" />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli')
    expect(frame).toContain('v1.2.3')
    expect(frame).toContain('bun 1.3.0')
    expect(frame).toContain('claude')
    expect(frame).toContain('/Users/me/proj')
  })

  it('collapses to 1 row at narrow width <80', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <BannerHeader version="1.2.3" bunVersion="1.3.0" adapters={['claude']} cwd="/x" />,
      { width: 60, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli v1.2.3')
    const lines = frame.split('\n').filter((l) => l.trim().length > 0)
    expect(lines.length).toBeLessThanOrEqual(3)
  })
})
