/**
 * F-17 regression: CodingAgent.model is now part of the interface.
 * Verify every production agent class exposes a non-empty model string.
 *
 * P41-r9 (Phase 3 sunset): GeminiAgent, AntigravityCliAgent, OpencodeAgent
 * have been deleted along with their unit tests. The CLI tier survives only
 * for `claude-code` until Phase 4. Asserting `ClaudeAgent.model` covers the
 * full remaining interface contract.
 */
import { describe, it, expect } from 'vitest'
import { ClaudeAgent } from '../../src/agents/claude-agent'

describe('CodingAgent.model — interface contract (F-17)', () => {
  it('ClaudeAgent: model is a non-empty string', () => {
    const agent = new ClaudeAgent()
    expect(typeof agent.model).toBe('string')
    expect(agent.model.length).toBeGreaterThan(0)
  })

  it('ClaudeAgent uses custom model when provided', () => {
    const agent = new ClaudeAgent('claude-opus-4-6') // CI-allow-literal
    expect(agent.model).toBe('claude-opus-4-6') // CI-allow-literal
  })
})
