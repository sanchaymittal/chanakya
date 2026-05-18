import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { TaskList } from '../../../src/tui/ui/TaskList.js'

describe('TaskList', () => {
  it('init phase marks ■ init, □ for tool/message/done', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <TaskList phase="init" />,
      { width: 60, height: 6 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toMatch(/■\s+init/)
    expect(frame).toMatch(/□\s+tool/)
    expect(frame).toMatch(/□\s+message/)
    expect(frame).toMatch(/□\s+done/)
  })

  it('thinking phase shows init as ✓ and tool as ■', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <TaskList phase="thinking" />,
      { width: 60, height: 6 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toMatch(/✓\s+init/)
    expect(frame).toMatch(/■\s+tool/)
  })
})
