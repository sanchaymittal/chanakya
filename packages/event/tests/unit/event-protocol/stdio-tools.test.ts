import { describe, it, expect } from 'vitest'

describe('stdio-server tool registration', () => {
  it('exports TOOL_DEFS that include the new event-protocol tools', async () => {
    const mod = await import('../../../../daemon/dist/mcp/tool-defs.js') as { TOOL_DEFS: { name: string }[] }
    const names = mod.TOOL_DEFS.map(t => t.name).sort()
    expect(names).toContain('subscribe')
    expect(names).toContain('unsubscribe')
    expect(names).toContain('list_subscriptions')
    expect(names).toContain('sub_ping')
    expect(names).toContain('rotate_signing_key')
    expect(names).toContain('dispatch')
    expect(names).toContain('tail')
    expect(names).toContain('cancel')
  })
})
