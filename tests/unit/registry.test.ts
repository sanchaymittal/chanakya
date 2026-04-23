import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'

vi.mock('fs/promises')

describe('loadRegistry', () => {
  const mockModelsJson = {
    agents: [
      {
        name: 'gemini',
        cli: 'gemini',
        checkAvailable: 'which gemini',
        quotaCheckCmd: "gemini -p 'hi' 2>&1",
        quotaErrorPattern: 'quota',
        quotaCheckTTLHours: 6,
        models: [
          { id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] },
        ],
      },
    ],
  }

  beforeEach(() => {
    vi.resetModules()
    // Default: all fs.readFile calls reject with ENOENT so ENOENT guards work
    vi.mocked(fs.readFile).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    // Default: readdir returns empty array so loadDropIns finds no drop-ins
    vi.mocked(fs.readdir).mockResolvedValue([] as any)
    vi.mocked(fs.mkdir).mockResolvedValue(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValue(undefined as any)
  })

  it('reads ~/.chanakya/models.json when it exists', async () => {
    // First readFile call = seed path (config/default-registry.json) → returns mockModelsJson
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(mockModelsJson) as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    expect(registry.agents).toHaveLength(1)
    expect(registry.agents[0].name).toBe('gemini')
  })

  it('writes defaults from catalog on first boot when models.json missing', async () => {
    // All readFile calls reject with ENOENT (set in beforeEach) — seed file missing,
    // cache files missing. buildDefaults() uses static models from catalog where
    // available; opencode falls back to [] on fetch failure.
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    // gemini + claude-code + antigravity all have static model lists → ≥ 3 agents
    expect(registry.agents.length).toBeGreaterThanOrEqual(3)
  })

  it('every loaded model has effort and intents', async () => {
    // First readFile call = seed path → returns mockModelsJson
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(mockModelsJson) as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    for (const agent of registry.agents) {
      for (const model of agent.models) {
        expect(['low', 'medium', 'high', 'xhigh', 'max']).toContain(model.effort)
        expect(Array.isArray(model.intents)).toBe(true)
        expect(model.intents.length).toBeGreaterThan(0)
      }
    }
  })
})
