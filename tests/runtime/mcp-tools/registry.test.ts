import { describe, it, expect } from 'vitest'
import { ToolRegistry } from '../../../src/runtime/mcp-tools/registry'
import type { ToolDefinition, ToolHandler } from '../../../src/runtime/mcp-tools/registry'

describe('ToolRegistry', () => {
  it('registers a tool and retrieves its definition', () => {
    const registry = new ToolRegistry()
    const def: ToolDefinition = {
      name: 'noop',
      description: 'no-op tool',
      inputSchema: { type: 'object', properties: {}, required: [] },
    }
    const handler: ToolHandler = async () => JSON.stringify({ ok: true })
    registry.register(def, handler)
    expect(registry.list()).toEqual([def])
    expect(registry.has('noop')).toBe(true)
  })

  it('dispatches by name', async () => {
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'echo',
        description: 'echo',
        inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] },
      },
      async (input) => JSON.stringify({ echoed: input.msg }),
    )
    const result = await registry.dispatch('echo', { msg: 'hi' })
    expect(JSON.parse(result)).toEqual({ echoed: 'hi' })
  })

  it('throws on unknown tool', async () => {
    const registry = new ToolRegistry()
    await expect(registry.dispatch('nope', {})).rejects.toThrow(/unknown tool: nope/)
  })

  it('rejects duplicate registration', () => {
    const registry = new ToolRegistry()
    registry.register(
      { name: 'a', description: 'a', inputSchema: { type: 'object', properties: {}, required: [] } },
      async () => 'ok',
    )
    expect(() =>
      registry.register(
        { name: 'a', description: 'a2', inputSchema: { type: 'object', properties: {}, required: [] } },
        async () => 'ok',
      ),
    ).toThrow(/already registered/)
  })
})
