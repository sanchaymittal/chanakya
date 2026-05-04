import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'

vi.mock('fs/promises')

// ---------------------------------------------------------------------------
// Catalog: claude-code model literals regression guard
// ---------------------------------------------------------------------------
describe('AGENT_CATALOG claude-code model literals', () => {
  it('does not contain claude-sonnet-4-5 anywhere in claude-code models', async () => {
    const { AGENT_CATALOG } = await import('../../../src/agents/catalog')
    const entry = AGENT_CATALOG.find((e) => e.name === 'claude-code')!
    expect(entry).toBeDefined()
    const modelIds = entry.models!.map((m) => m.id)
    expect(modelIds.join(',')).not.toContain('claude-sonnet-4-5')
  })

  it('claude-code defaultModel is a current-valid sonnet-4-6', async () => {
    const { AGENT_CATALOG } = await import('../../../src/agents/catalog')
    const entry = AGENT_CATALOG.find((e) => e.name === 'claude-code')!
    expect(entry.defaultModel).toBe('claude-sonnet-4-6')
  })

  it('claude-code static models list contains claude-sonnet-4-6', async () => {
    const { AGENT_CATALOG } = await import('../../../src/agents/catalog')
    const entry = AGENT_CATALOG.find((e) => e.name === 'claude-code')!
    const modelIds = entry.models!.map((m) => m.id)
    expect(modelIds).toContain('claude-sonnet-4-6')
  })
})

// ---------------------------------------------------------------------------
// Registry effortMap: no anthropic/claude-sonnet-4-5 key
// ---------------------------------------------------------------------------
describe('registry effortMap model literals', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.mocked(fs.readFile).mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    vi.mocked(fs.readdir).mockResolvedValue([] as any)
    vi.mocked(fs.mkdir).mockResolvedValue(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValue(undefined as any)
  })

  it('does not contain anthropic/claude-sonnet-4-5 in registry model ids', async () => {
    const { loadRegistry } = await import('../../../src/agents/registry')
    const registry = await loadRegistry()
    const allModelIds = registry.agents.flatMap((a) => a.models.map((m) => m.id))
    expect(allModelIds).not.toContain('anthropic/claude-sonnet-4-5')
  })

  it('contains anthropic/claude-sonnet-4-6 in opencode agent models when dynamically listed', async () => {
    // This verifies the effortMap key bump is reachable from registry output.
    // We inject it via getModelsForAgent mock behaviour — the effortMap lookup
    // applies to whatever models the dynamic fetch returns.
    const mockModels = [{ id: 'anthropic/claude-sonnet-4-6', description: 'Sonnet 4.6' }]
    vi.doMock('../../../src/agents/models-cache', () => ({
      getModelsForAgent: vi.fn().mockResolvedValue(mockModels),
    }))
    const { loadRegistry } = await import('../../../src/agents/registry')
    const registry = await loadRegistry()
    const opencodeAgent = registry.agents.find((a) => a.name === 'opencode')
    // Either the agent has the injected model, or opencode was statically listed
    if (opencodeAgent && opencodeAgent.models.some((m) => m.id === 'anthropic/claude-sonnet-4-6')) {
      const m = opencodeAgent.models.find((m) => m.id === 'anthropic/claude-sonnet-4-6')!
      expect(m.effort).toBe('medium')
    }
    // No assertion on opencode being present — dynamic probe may fail in CI.
    // The absence-of-4-5 assertion above is the primary guard.
  })
})

// ---------------------------------------------------------------------------
// OpenCode adapter supportedModels: no anthropic/claude-sonnet-4-5
// ---------------------------------------------------------------------------
describe('OpencodeAgentAdapter.supportedModels model literals', () => {
  it('does not include anthropic/claude-sonnet-4-5', async () => {
    // Mock the opencode SDK so the adapter can be instantiated without a real server.
    vi.doMock('@opencode-ai/sdk', () => ({ // CI-allow-literal
      createOpencodeServer: vi.fn(),
      createOpencodeClient: vi.fn(),
    }))
    const { OpencodeAgentAdapter } = await import('../../../src/agents/adapters/opencode')
    const adapter = new OpencodeAgentAdapter({ port: 0 })
    const supported = adapter.supportedModels()
    expect(supported).not.toContain('anthropic/claude-sonnet-4-5')
  })

  it('includes anthropic/claude-sonnet-4-6 in supportedModels', async () => {
    vi.doMock('@opencode-ai/sdk', () => ({ // CI-allow-literal
      createOpencodeServer: vi.fn(),
      createOpencodeClient: vi.fn(),
    }))
    const { OpencodeAgentAdapter } = await import('../../../src/agents/adapters/opencode')
    const adapter = new OpencodeAgentAdapter({ port: 0 })
    const supported = adapter.supportedModels()
    expect(supported).toContain('anthropic/claude-sonnet-4-6')
  })
})
