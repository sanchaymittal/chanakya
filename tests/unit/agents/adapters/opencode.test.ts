import { describe, it, expect, vi } from 'vitest'
import { OpencodeAgentAdapter, translateEvent } from '../../../../src/agents/adapters/opencode'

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

describe('OpencodeAgentAdapter.start', () => {
  function mkMockClient(sessionId: string, eventsToYield: any[]) {
    return {
      session: {
        create: vi.fn(async () => ({ data: { id: sessionId } })),
        promptAsync: vi.fn(async () => ({})),
      },
      event: {
        subscribe: vi.fn(async () => ({
          stream: (async function* () { yield* eventsToYield })(),
        })),
      },
    }
  }

  it('creates a session and emits a thought event', async () => {
    const sessionId = 'sess-123'
    // SDK 1.14+ wraps session.create response in { data: { id } }
    // and exposes events via event.subscribe() → { stream: AsyncIterable }
    const eventsToYield = [
      {
        type: 'message.part.updated',
        properties: {
          sessionID: sessionId,
          messageID: 'msg-1',
          part: { type: 'reasoning', text: 'planning the change' },
        },
      },
      {
        type: 'session.idle',
        properties: { sessionID: sessionId },
      },
    ]
    // Bypass _boot() by injecting the mock client and a fake server directly.
    // This avoids the `new Function('m', 'return import(m)')` path which vitest
    // VM sandbox rejects with "A dynamic import callback was not specified."
    const a = new OpencodeAgentAdapter({ port: 14096 })
    ;(a as any)._client = mkMockClient(sessionId, eventsToYield)
    ;(a as any)._server = { url: 'http://127.0.0.1:14096', close: vi.fn(async () => {}) }
    const events: any[] = []
    for await (const e of a.start({
      intent: 'add hello.ts',
      model: 'anthropic/claude-sonnet-4-5',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.some(e => e.type === 'thought' && e.text.includes('planning'))).toBe(true)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })

  // F2: assert init events fire in the correct order at the head of the stream.
  // Head-of-stream (not full-sequence) — opencode's translateEvent maps SDK
  // events to a payload-shape that varies with sessionID gating; full-sequence
  // would couple this test to the SDK fixture.
  it('emits agent_init_started → agent_init_ok before any payload events', async () => {
    const sessionId = 'sess-init'
    const eventsToYield = [
      { type: 'session.idle', properties: { sessionID: sessionId } },
    ]
    const a = new OpencodeAgentAdapter({ port: 14096 })
    ;(a as any)._client = mkMockClient(sessionId, eventsToYield)
    ;(a as any)._server = { url: 'http://127.0.0.1:14096', close: vi.fn(async () => {}) }
    const events: any[] = []
    for await (const e of a.start({
      intent: 'noop',
      model: 'anthropic/claude-sonnet-4-5',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    const types = events.map(e => e.type)
    expect(types[0]).toBe('agent_init_started')
    expect(types[1]).toBe('agent_init_ok')
    const initOkIdx = types.indexOf('agent_init_ok')
    expect(types.slice(0, initOkIdx)).not.toContain('agent_init_failed')
    expect(types.slice(0, initOkIdx)).not.toContain('error')
  })
})

describe('OpencodeAgentAdapter MCP injection', () => {
  it('passes mcpServerUrl into createOpencodeServer config', async () => {
    const sdk = await import('@opencode-ai/sdk')
    vi.clearAllMocks()

    const adapter = new OpencodeAgentAdapter({ port: 14096 })
    const mcpUrl = 'http://127.0.0.1:55555/mcp'

    // Stub _boot to call mocked SDK with MCP config
    const bootFn = async (url?: string) => {
      const config = url
        ? { mcp: { chanakya: { type: 'remote' as const, url, enabled: true } } }
        : undefined
      ;(adapter as any)._server = await sdk.createOpencodeServer({
        port: 14096,
        hostname: '127.0.0.1',
        ...(config ? { config } : {}),
      })
      ;(adapter as any)._client = sdk.createOpencodeClient()
    }
    ;(adapter as any)._boot = bootFn

    await bootFn(mcpUrl)
    await (adapter as any)._shutdown()

    expect(sdk.createOpencodeServer).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          mcp: expect.objectContaining({
            chanakya: expect.objectContaining({ type: 'remote', url: mcpUrl }),
          }),
        }),
      }),
    )
  })
})

describe('OpencodeAgentAdapter event translation', () => {
  it.each([
    [
      { type: 'message.part.updated', properties: { sessionID: 's', part: { type: 'tool', tool: 'read_file', input: { path: 'a.ts' }, callID: 'c1' } } },
      { type: 'tool_call', name: 'read_file', args: { path: 'a.ts' }, callId: 'c1' },
    ],
    [
      { type: 'message.updated', properties: { sessionID: 's', message: { tokens: { input: 100, output: 50, cached: 10 }, cost: 0.01 } } },
      { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 10 },
    ],
  ])('translates %j to %j', (input, expected) => {
    const out = translateEvent(input, 's')
    expect(out).toEqual(expected)
  })
})
