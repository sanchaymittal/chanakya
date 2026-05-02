import { describe, it, expect } from 'vitest'
import { getAdapter } from '../../../../src/agents/adapters'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'

describe('getAdapter', () => {
  it('constructs OpencodeAgentAdapter when name = "opencode"', () => {
    const a = getAdapter('opencode', { port: 4096 })
    expect(a).toBeInstanceOf(OpencodeAgentAdapter)
    expect(a.name).toBe('opencode')
  })

  it('constructs AntigravityAgentAdapter when name = "antigravity"', () => {
    const a = getAdapter('antigravity', {})
    expect(a).toBeInstanceOf(AntigravityAgentAdapter)
    expect(a.name).toBe('antigravity')
  })

  it('throws for unknown adapter name', () => {
    expect(() => getAdapter('nope', {})).toThrow(/unknown adapter/i)
  })
})
