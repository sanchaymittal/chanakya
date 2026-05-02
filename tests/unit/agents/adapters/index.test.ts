import { describe, it, expect } from 'vitest'
import { getAdapter } from '../../../../src/agents/adapters'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'

describe('getAdapter', () => {
  it('constructs OpencodeAgentAdapter when name = "opencode"', () => {
    const a = getAdapter('opencode', { port: 4096 })
    expect(a).toBeInstanceOf(OpencodeAgentAdapter)
    expect(a.name).toBe('opencode')
  })

  it('throws for unknown adapter name', () => {
    expect(() => getAdapter('nope', {})).toThrow(/unknown adapter/i)
  })
})
