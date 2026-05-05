import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../../../src/agents/catalog', async () => {
  const actual = await vi.importActual<typeof import('../../../src/agents/catalog')>('../../../src/agents/catalog')
  return {
    ...actual,
    selectAgent: vi.fn(async (agentFlag: string | undefined, modelFlag: string | undefined, _ctx: Record<string, unknown>) => ({
      name: !agentFlag || agentFlag === 'auto' ? 'gemini' : agentFlag,
      model: modelFlag ?? 'gemini-2.5-pro',
    })),
  }
})

vi.mock('../../../src/core/dispatch-one-task', () => ({
  loadChanakyaConfig: vi.fn(async () => ({ agents: {} })),
}))

import { selectTool } from '../../../src/runtime/mcp-tools/select'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('select MCP tool', () => {
  let server: ChanakayaStdioServer
  beforeEach(() => {
    vi.clearAllMocks()
    server = new ChanakayaStdioServer()
  })

  it('exposes def with name=select', () => {
    expect(selectTool.def.name).toBe('select')
    expect(selectTool.def.inputSchema.required).toEqual(['intent'])
  })

  it('returns agent + model + effort + intentCategory for an intent', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'add validation to /api/users' }))
    expect(result.status).toBe('success')
    expect(result.agent).toBe('gemini')
    expect(result.model).toBe('gemini-2.5-pro')
    expect(result.effort).toBe('medium')
    expect(result.intentCategory).toBe('coding')
    expect(result.reasoning).toBeDefined()
  })

  it('honors hints.provider', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'fix bug', hints: { provider: 'claude-code' } }))
    expect(result.agent).toBe('claude-code')
  })

  it('rejects empty intent', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: '' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/intent is required/)
  })

  it('passes hints.exclude through as excludeAgents', async () => {
    const { selectAgent } = await import('../../../src/agents/catalog')
    const handler = selectTool.makeHandler(server)
    await handler({ intent: 'fix bug', hints: { exclude: ['gemini', 'opencode'] } })
    expect(vi.mocked(selectAgent)).toHaveBeenCalledWith(
      undefined,
      undefined,
      expect.objectContaining({ excludeAgents: ['gemini', 'opencode'] }),
    )
  })

  it('honors hints.effort', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'fix bug', hints: { effort: 'high' } }))
    expect(result.effort).toBe('high')
  })
})
