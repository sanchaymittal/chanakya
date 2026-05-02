// tests/unit/agents/adapters/antigravity.test.ts
import { describe, it, expect } from 'vitest'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'

describe('AntigravityAgentAdapter', () => {
  it('has name "antigravity"', () => {
    expect(new AntigravityAgentAdapter({}).name).toBe('antigravity')
  })

  it('supportedModels returns multi-family list (gemini + claude + gpt-oss)', () => {
    const ms = new AntigravityAgentAdapter({}).supportedModels()
    expect(ms.some(m => m.includes('gemini-3-flash'))).toBe(true)
    expect(ms.some(m => m.includes('claude-sonnet'))).toBe(true)
    expect(ms.some(m => m.includes('gpt-oss'))).toBe(true)
  })
})
