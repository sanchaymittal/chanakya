import { describe, it, expect } from 'vitest'
import { renderLine } from '../../../src/tui/render/render.js'
import type { RenderRow } from '../../../src/tui/render/types.js'

const r = (
  adapter: string,
  wallSec: number,
  ageSec: number,
  phase: 'init' | 'tool' | 'thinking',
): RenderRow => ({ adapter, wallSec, ageSec, phase })

describe('renderLine', () => {
  it('returns empty string for no rows', () => {
    expect(renderLine([], { maxCols: 80, color: false })).toBe('')
  })

  it('renders single row', () => {
    const out = renderLine([r('claude-code', 12, 1, 'tool')], { maxCols: 80, color: false })
    expect(out).toBe('⏺ 1 cnk · claude-code 12s ⚙')
  })

  it('renders multiple rows joined with " · "', () => {
    const out = renderLine(
      [
        r('claude-code', 12, 1, 'tool'),
        r('codex', 8, 1, 'thinking'),
        r('gemini', 4, 1, 'init'),
      ],
      { maxCols: 80, color: false },
    )
    expect(out).toBe('⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭 · gemini 4s ⏳')
  })

  it('appends "(silent Ns)" when ageSec > 5', () => {
    const out = renderLine([r('gemini', 60, 30, 'init')], { maxCols: 80, color: false })
    expect(out).toBe('⏺ 1 cnk · gemini 1m0s ⏳ (silent 30s)')
  })

  it('truncates with "+N more" when overflow', () => {
    const rows = [
      r('claude-code', 12, 1, 'tool'),
      r('codex', 8, 1, 'thinking'),
      r('gemini', 4, 1, 'init'),
      r('opencode', 3, 1, 'thinking'),
      r('antigravity', 2, 1, 'thinking'),
    ]
    const out = renderLine(rows, { maxCols: 60, color: false })
    expect(out).toContain('+')
    expect(out.length).toBeLessThanOrEqual(60)
  })

  it('truncates adapter name to 16 chars', () => {
    const out = renderLine([r('extremely-long-adapter-name', 1, 1, 'thinking')], {
      maxCols: 80,
      color: false,
    })
    expect(out).toContain('extremely-long-a')
    expect(out).not.toContain('extremely-long-adapter-name')
  })

  it('emits ANSI dim when color: true', () => {
    const out = renderLine([r('codex', 1, 1, 'thinking')], { maxCols: 80, color: true })
    expect(out).toContain('[')
  })

  it('omits ANSI when color: false', () => {
    const out = renderLine([r('codex', 1, 1, 'thinking')], { maxCols: 80, color: false })
    expect(out).not.toContain('[')
  })
})
