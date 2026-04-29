/**
 * F-17 regression: CodingAgent.model is now part of the interface.
 * Verify every production agent class exposes a non-empty model string.
 */
import { describe, it, expect } from 'vitest'
import { GeminiAgent } from '../../src/agents/gemini-agent'
import { ClaudeAgent } from '../../src/agents/claude-agent'
import { AntigravityCliAgent } from '../../src/agents/antigravity-cli-agent'
import { OpencodeAgent } from '../../src/agents/opencode-agent'
import type { CodingAgent } from '../../src/agents/index'

describe('CodingAgent.model — interface contract (F-17)', () => {
  const agents: CodingAgent[] = [
    new GeminiAgent(),
    new ClaudeAgent(),
    new AntigravityCliAgent(),
    new OpencodeAgent(),
  ]

  agents.forEach(agent => {
    it(`${agent.name}: model is a non-empty string`, () => {
      expect(typeof agent.model).toBe('string')
      expect(agent.model.length).toBeGreaterThan(0)
    })
  })

  it('GeminiAgent uses custom model when provided', () => {
    const agent = new GeminiAgent('gemini-custom-model') // CI-allow-literal
    expect(agent.model).toBe('gemini-custom-model') // CI-allow-literal
  })

  it('ClaudeAgent uses custom model when provided', () => {
    const agent = new ClaudeAgent('claude-opus-4-6') // CI-allow-literal
    expect(agent.model).toBe('claude-opus-4-6') // CI-allow-literal
  })
})
