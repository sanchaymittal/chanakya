import { describe, it, expect, vi } from 'vitest'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'

vi.mock('@opencode-ai/sdk', () => ({
  createOpencodeServer: vi.fn(async () => ({
    url: 'http://127.0.0.1:14096',
    close: vi.fn(async () => {}),
  })),
  createOpencodeClient: vi.fn(() => ({})),
}))

describe('OpencodeAgentAdapter', () => {
  it('has name "opencode"', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    expect(a.name).toBe('opencode')
  })

  it('returns a non-empty supportedModels list', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    const ms = a.supportedModels()
    expect(ms.length).toBeGreaterThan(0)
    expect(ms.some(m => m.startsWith('anthropic/'))).toBe(true)
  })

  it('quota returns unknown/healthy without probing', async () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    const q = await a.quota()
    expect(q.remaining).toBe('unknown')
    expect(q.healthy).toBe(true)
  })
})

describe('OpencodeAgentAdapter lifecycle', () => {
  it('boots the embedded server on first dispatch', async () => {
    const sdk = await import('@opencode-ai/sdk')
    const a = new OpencodeAgentAdapter({ port: 14096, password: 'secret' })
    // Boot is internal; expose via a `_boot` method for testability.
    await (a as any)._boot()
    expect(sdk.createOpencodeServer).toHaveBeenCalledTimes(1)
    expect(sdk.createOpencodeServer).toHaveBeenCalledWith(expect.objectContaining({
      port: 14096,
      hostname: '127.0.0.1',
    }))
    await (a as any)._shutdown()
  })

  it('reuses the server across dispatches', async () => {
    const sdk = await import('@opencode-ai/sdk')
    vi.clearAllMocks()
    const a = new OpencodeAgentAdapter({ port: 14096 })
    await (a as any)._boot()
    await (a as any)._boot()
    expect(sdk.createOpencodeServer).toHaveBeenCalledTimes(1)
    await (a as any)._shutdown()
  })
})
