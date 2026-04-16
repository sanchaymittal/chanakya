import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'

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

  it('reads ~/.chanakya/models.json when it exists', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(mockModelsJson) as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    expect(registry.agents).toHaveLength(1)
    expect(registry.agents[0].name).toBe('gemini')
  })

  it('writes defaults from catalog on first boot when models.json missing', async () => {
    vi.mocked(fs.readFile).mockRejectedValueOnce({ code: 'ENOENT' })
    vi.mocked(fs.mkdir).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValueOnce(undefined as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    expect(registry.agents.length).toBeGreaterThanOrEqual(3)
    expect(fs.writeFile).toHaveBeenCalledWith(
      path.join(os.homedir(), '.chanakya', 'models.json'),
      expect.any(String),
      'utf-8'
    )
  })

  it('every loaded model has effort and intents', async () => {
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
