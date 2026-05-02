import { describe, it, expect } from 'vitest'
import { getAdapter } from '../../../../src/agents/adapters'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'
import { CodexAgentAdapter } from '../../../../src/agents/adapters/codex'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'
import { GeminiAgentAdapter } from '../../../../src/agents/adapters/gemini'

describe('getAdapter', () => {
  it('constructs OpencodeAgentAdapter when name = "opencode"', () => {
    const a = getAdapter('opencode', { port: 4096 })
    expect(a).toBeInstanceOf(OpencodeAgentAdapter)
    expect(a.name).toBe('opencode')
  })

  it('throws for unknown adapter name', () => {
    expect(() => getAdapter('nope', {})).toThrow(/unknown adapter/i)
  })

  it('constructs CodexAgentAdapter when name = "codex"', () => {
    const a = getAdapter('codex', { apiKey: 'sk-test' }) // CI-allow-literal
    expect(a).toBeInstanceOf(CodexAgentAdapter)
    expect(a.name).toBe('codex')
  })

  it('constructs AntigravityAgentAdapter when name = "antigravity"', () => {
    const a = getAdapter('antigravity', {})
    expect(a).toBeInstanceOf(AntigravityAgentAdapter)
    expect(a.name).toBe('antigravity')
  })

  it('constructs GeminiAgentAdapter when name = "gemini"', () => {
    const a = getAdapter('gemini', {})
    expect(a).toBeInstanceOf(GeminiAgentAdapter)
    expect(a.name).toBe('gemini')
  })
})
