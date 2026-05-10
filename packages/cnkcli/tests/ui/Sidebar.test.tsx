import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Sidebar } from '../../src/ui/Sidebar.js'

describe('Sidebar', () => {
  it('renders empty state when no subagents', () => {
    const { lastFrame } = render(<Sidebar rows={[]} selectedId={null} />)
    expect(lastFrame()).toMatch(/no active/i)
  })

  it('renders one row per live subagent with selection cursor', () => {
    const rows = [
      { subagentId: 'aaaaa', adapter: 'codex', pid: 1, startedAt: Date.now() - 5000, phase: 'tool' as const, wallSec: 5, ageSec: 1 },
      { subagentId: 'bbbbb', adapter: 'gemini', pid: 2, startedAt: Date.now() - 9000, phase: 'thinking' as const, wallSec: 9, ageSec: 1 },
    ]
    const { lastFrame } = render(<Sidebar rows={rows} selectedId="aaaaa" />)
    const out = lastFrame() ?? ''
    expect(out).toMatch(/►/)
    expect(out).toMatch(/codex/)
    expect(out).toMatch(/gemini/)
  })
})
