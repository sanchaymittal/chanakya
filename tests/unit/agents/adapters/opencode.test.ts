import { describe, it, expect } from 'vitest'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'

describe('OpencodeAgentAdapter', () => {
  it('has name "opencode"', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    expect(a.name).toBe('opencode')
  })

  it('returns a non-empty supportedModels list', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    const ms = a.supportedModels()
    expect(ms.length).toBeGreaterThan(0)
    expect(ms.some(m => m.startsWith('anthropic/'))).toBe(true)
  })

  it('quota returns unknown/healthy without probing', async () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    const q = await a.quota()
    expect(q.remaining).toBe('unknown')
    expect(q.healthy).toBe(true)
  })
})
