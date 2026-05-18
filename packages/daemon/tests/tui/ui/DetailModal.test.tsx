import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('DetailModal', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined

  beforeEach(() => {
    vi.resetModules()
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-dm-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  const idA = '00000000-0000-4000-8000-000000000001'

  function seed(events: object[]): void {
    const path = join(tmpHome, 'subagents', `${idA}.jsonl`)
    const lines = events.map((e, i) =>
      JSON.stringify({ ts: new Date(1_000_000_000 + i * 1000).toISOString(), event: e }),
    ).join('\n')
    writeFileSync(path, lines + '\n')
    utimesSync(path, 1_000_000, 1_000_000)
  }

  it('renders header (intent + cwd + agent) and events', async () => {
    seed([
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review pr' },
      { type: 'tool_call', name: 'ls', callId: 'c1' },
      { type: 'done' },
    ])
    const { DetailModal } = await import('../../../src/tui/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('review pr')
    expect(frame).toContain('/x')
    expect(frame).toContain('tool_call ls')
    expect(frame).toContain('done')
    expect(frame).toContain('Esc close')
  })

  it('renders header even when JSONL has only subagent_started', async () => {
    seed([
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'placeholder' },
    ])
    const { DetailModal } = await import('../../../src/tui/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('placeholder')
  })

  it('renders border (verified via border prop set true)', async () => {
    seed([{ type: 'subagent_started', agent: 'x', cwd: '/y' }])
    const { DetailModal } = await import('../../../src/tui/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // border={true} + borderStyle="single" should render some box-drawing glyph
    const hasBorder = /[┌─┐│└┘╭╮╰╯═║╔╗╚╝]/.test(frame)
    expect(hasBorder).toBe(true)
  })
})
