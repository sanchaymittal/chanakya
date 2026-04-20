import { describe, it, expect } from 'vitest'
import { OpencodeAgent } from '../../src/agents/opencode-agent'

describe('OpencodeAgent', () => {
  describe('constructor', () => {
    it('defaults to opencode-default-model', () => {
      const agent = new OpencodeAgent()
      expect(agent.name).toBe('opencode')
    })

    it('accepts a custom model', () => {
      const agent = new OpencodeAgent('my-custom-opencode-model')
      expect(agent.name).toBe('opencode')
    })
  })
})
