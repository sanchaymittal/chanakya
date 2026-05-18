import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

describe('theme', () => {
  let originalNoColor: string | undefined
  beforeEach(() => {
    vi.resetModules()
    originalNoColor = process.env.NO_COLOR
  })
  afterEach(() => {
    if (originalNoColor !== undefined) process.env.NO_COLOR = originalNoColor
    else delete process.env.NO_COLOR
  })

  it('exports Tokyo Night palette when NO_COLOR unset', async () => {
    delete process.env.NO_COLOR
    const { theme } = await import('../../../src/tui/ui/theme.js')
    expect(theme.accent).toBe('#7aa2f7')
    expect(theme.ok).toBe('#9ece6a')
    expect(theme.err).toBe('#f7768e')
  })

  it('returns undefined for all tokens when NO_COLOR set', async () => {
    process.env.NO_COLOR = '1'
    vi.resetModules()
    const mod = await import('../../../src/tui/ui/theme.js')
    expect(mod.theme.accent).toBeUndefined()
    expect(mod.theme.ok).toBeUndefined()
  })

  it('phaseColor maps phase to token', async () => {
    delete process.env.NO_COLOR
    vi.resetModules()
    const { phaseColor } = await import('../../../src/tui/ui/theme.js')
    expect(phaseColor('done')).toBe('#9ece6a')
    expect(phaseColor('error')).toBe('#f7768e')
    expect(phaseColor('cancelled')).toBe('#e0af68')
    expect(phaseColor('running')).toBe('#7dcfff')
    expect(phaseColor('thinking')).toBe('#7dcfff')
  })
})
