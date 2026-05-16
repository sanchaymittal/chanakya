import { describe, it, expect } from 'vitest'
import { AGENT_CATALOG } from '../../../src/agents/catalog'

// ---------------------------------------------------------------------------
// Guard: catalog model literals must be current-valid ids.
// Retired model ids here indicate dispatch will fail at runtime with
// "Model not found". Keep updated as Anthropic and other providers rotate.
// ---------------------------------------------------------------------------

const RETIRED_IDS = [
  'claude-sonnet-4-5',
  'anthropic/claude-sonnet-4-5',
  'opencode/claude-sonnet-4-5',
  'anthropic/claude-opus-4-5',
  'opencode/claude-opus-4-5',
]

describe('catalog model literals', () => {
  it('claude-code defaultModel is not a retired id', () => {
    const entry = AGENT_CATALOG.find(e => e.name === 'claude-code')
    expect(entry).toBeDefined()
    for (const retired of RETIRED_IDS) {
      expect(entry!.defaultModel, `claude-code defaultModel must not be ${retired}`).not.toBe(retired)
    }
  })

  it('claude-code static model list contains no retired ids', () => {
    const entry = AGENT_CATALOG.find(e => e.name === 'claude-code')
    expect(entry).toBeDefined()
    const modelIds = (entry!.models ?? []).map(m => m.id)
    for (const retired of RETIRED_IDS) {
      expect(modelIds, `claude-code models must not include ${retired}`).not.toContain(retired)
    }
  })

  it('opencode defaultModel is not a retired id', () => {
    const entry = AGENT_CATALOG.find(e => e.name === 'opencode')
    expect(entry).toBeDefined()
    for (const retired of RETIRED_IDS) {
      expect(entry!.defaultModel, `opencode defaultModel must not be ${retired}`).not.toBe(retired)
    }
  })

  it('all agents defaultModels are not retired ids', () => {
    for (const agent of AGENT_CATALOG) {
      for (const retired of RETIRED_IDS) {
        expect(
          agent.defaultModel,
          `agent ${agent.name} defaultModel must not be ${retired}`,
        ).not.toBe(retired)
      }
    }
  })
})
