import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ThinkingTicker } from '../../../src/tui/ui/ThinkingTicker.js'

describe('ThinkingTicker', () => {
  it('renders verb + wallSec + tokens for thinking phase', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ThinkingTicker subagentId="abc" phase="thinking" wallSec={9} tokensIn={300} tokensOut={61} />,
      { width: 80, height: 4 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('9s')
    expect(frame).toContain('0.4k')
    expect(frame).toContain('thinking')
    expect(/Chanakyaing|Computing|Pondering|Reasoning|Cogitating/.test(frame)).toBe(true)
  })

  it('returns null when phase=done', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ThinkingTicker subagentId="abc" phase="done" wallSec={5} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    await renderOnce()
    expect(captureCharFrame().trim()).toBe('')
  })

  it('verb stable across re-renders for same subagentId', async () => {
    const a = await testRender(
      <ThinkingTicker subagentId="stable-id" phase="tool" wallSec={1} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    await a.renderOnce()
    const b = await testRender(
      <ThinkingTicker subagentId="stable-id" phase="tool" wallSec={2} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    await b.renderOnce()
    const verbA = /(Chanakyaing|Computing|Pondering|Reasoning|Cogitating)/.exec(a.captureCharFrame())?.[1]
    const verbB = /(Chanakyaing|Computing|Pondering|Reasoning|Cogitating)/.exec(b.captureCharFrame())?.[1]
    expect(verbA).toBeDefined()
    expect(verbA).toBe(verbB)
  })
})
