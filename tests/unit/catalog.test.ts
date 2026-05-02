import { describe, it, expect } from 'vitest'
import {
  AGENT_CATALOG,
  getAgent,
  getDefaultModel,
  getDefaultTier,
  listAgents,
} from '../../src/agents/catalog'
import type { AgentName } from '../../src/agents/catalog'

describe('AGENT_CATALOG', () => {
  it('contains exactly four entries: gemini, claude-code, antigravity, and opencode', () => {
    expect(AGENT_CATALOG).toHaveLength(4)
    const names = AGENT_CATALOG.map((e) => e.name)
    expect(names).toContain('gemini')
    expect(names).toContain('claude-code')
    expect(names).toContain('antigravity')
    expect(names).toContain('opencode')
  })

  it('gemini entry has expected shape', () => {
    const entry = AGENT_CATALOG.find((e) => e.name === 'gemini')!
    expect(entry.cli).toBe('gemini')
    expect(entry.defaultModel).toBe('gemini-3.1-flash-lite-preview')
    expect(entry.models!.length).toBeGreaterThanOrEqual(2)
    expect(entry.models!.map((m) => m.id)).toContain('gemini-3.1-flash-lite-preview')
    expect(entry.models!.map((m) => m.id)).toContain('gemini-3.1-pro-preview')
    expect(entry.checkAvailable).toBe('which gemini')
    expect(entry.checkQuota).not.toBeNull()
    expect(typeof entry.listModels).toBe('string')
  })

  it('claude-code entry has expected shape', () => {
    const entry = AGENT_CATALOG.find((e) => e.name === 'claude-code')!
    expect(entry.cli).toBe('claude')
    expect(entry.defaultModel).toBe('claude-sonnet-4-6')
    expect(entry.models!.length).toBeGreaterThanOrEqual(3)
    expect(entry.models!.map((m) => m.id)).toContain('claude-sonnet-4-6')
    expect(entry.checkAvailable).toBe('which claude')
    expect(entry.checkQuota).toBeNull()
    expect(typeof entry.listModels).toBe('string')
  })

  it('antigravity entry has expected shape', () => {
    const entry = AGENT_CATALOG.find((e) => e.name === 'antigravity')!
    expect(entry.cli).toBe('ag')
    expect(entry.defaultModel).toBe('antigravity-claude-sonnet-4-6')
    expect(entry.models!.length).toBeGreaterThanOrEqual(6)
    expect(entry.models!.map((m) => m.id)).toContain('antigravity-claude-sonnet-4-6')
    expect(entry.models!.map((m) => m.id)).toContain('antigravity-gemini-3-flash')
    expect(entry.checkAvailable).toBe('ag chat --help')
    expect(entry.checkQuota).toBeNull()
    expect(typeof entry.listModels).toBe('string')
  })

  it('opencode entry has expected shape — models pulled dynamically (undefined)', () => {
    const entry = AGENT_CATALOG.find((e) => e.name === 'opencode')!
    expect(entry.cli).toBe('opencode')
    expect(entry.defaultModel).toBe('opencode/claude-sonnet-4-6')
    // opencode model list is now pulled dynamically via listModels + cache.
    expect(entry.models).toBeUndefined()
    expect(entry.checkAvailable).toBe('which opencode')
    expect(entry.checkQuota).toBeNull()
    expect(typeof entry.listModels).toBe('string')
  })

  it('every static model entry has id and description strings', () => {
    for (const agent of AGENT_CATALOG) {
      if (!agent.models) continue // dynamic-pull entries are exercised elsewhere
      for (const model of agent.models) {
        expect(typeof model.id).toBe('string')
        expect(model.id.length).toBeGreaterThan(0)
        expect(typeof model.description).toBe('string')
        expect(model.description.length).toBeGreaterThan(0)
      }
    }
  })
})

describe('getAgent', () => {
  it('returns the gemini entry for name "gemini"', () => {
    const entry = getAgent('gemini')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('gemini')
  })

  it('returns the claude-code entry for name "claude-code"', () => {
    const entry = getAgent('claude-code')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('claude-code')
  })

  it('returns the antigravity entry for name "antigravity"', () => {
    const entry = getAgent('antigravity')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('antigravity')
  })

  it('returns the opencode entry for name "opencode"', () => {
    const entry = getAgent('opencode')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('opencode')
  })

  it('returns undefined for unknown name (via type cast)', () => {
    const entry = getAgent('unknown' as AgentName)
    expect(entry).toBeUndefined()
  })
})

describe('getDefaultModel', () => {
  it('returns gemini-3.1-flash-lite-preview for gemini', () => {
    expect(getDefaultModel('gemini')).toBe('gemini-3.1-flash-lite-preview')
  })

  it('returns claude-sonnet-4-6 for claude-code', () => {
    expect(getDefaultModel('claude-code')).toBe('claude-sonnet-4-6')
  })

  it('returns antigravity-claude-sonnet-4-6 for antigravity', () => {
    expect(getDefaultModel('antigravity')).toBe('antigravity-claude-sonnet-4-6')
  })

  it('returns opencode/claude-sonnet-4-6 for opencode', () => {
    expect(getDefaultModel('opencode')).toBe('opencode/claude-sonnet-4-6')
  })

  it('returns undefined for unknown name (via type cast)', () => {
    expect(getDefaultModel('unknown' as AgentName)).toBeUndefined()
  })
})

describe('listAgents', () => {
  it('returns an array containing gemini, claude-code, antigravity, and opencode', () => {
    const agents = listAgents()
    expect(agents).toContain('gemini')
    expect(agents).toContain('claude-code')
    expect(agents).toContain('antigravity')
    expect(agents).toContain('opencode')
  })

  it('returns exactly 4 agents', () => {
    expect(listAgents()).toHaveLength(4)
  })
})

describe('getDefaultTier (P41-r8)', () => {
  it('returns "sdk" for every catalog entry whose SDK adapter is validated', () => {
    expect(getDefaultTier('gemini')).toBe('sdk')
    expect(getDefaultTier('claude-code')).toBe('sdk')
    expect(getDefaultTier('antigravity')).toBe('sdk')
    expect(getDefaultTier('opencode')).toBe('sdk')
  })

  it('returns "cli" for unknown / drop-in agents (safe default)', () => {
    expect(getDefaultTier('unknown-drop-in')).toBe('cli')
    expect(getDefaultTier(undefined)).toBe('cli')
  })

  it('returns "cli" for the auto sentinel (router decides per task)', () => {
    expect(getDefaultTier('auto')).toBe('cli')
  })

  it('every catalog entry declares a defaultTier', () => {
    for (const entry of AGENT_CATALOG) {
      expect(entry.defaultTier).toBeDefined()
    }
  })
})
