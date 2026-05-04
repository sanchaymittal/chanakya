import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GeminiAgentAdapter, translateAgentEvent } from '../../../../src/agents/adapters/gemini'

// Mock the SDK so tests don't need live credentials
vi.mock('@google/gemini-cli-core', () => { // CI-allow-literal
  const mockSend = vi.fn()
  const mockSubscribers = new Set<(e: any) => void>()
  const mockEvents: any[] = []
  const mockProtocol = {
    get events() { return mockEvents },
    subscribe: vi.fn((cb: (e: any) => void) => {
      mockSubscribers.add(cb)
      return () => mockSubscribers.delete(cb)
    }),
    send: mockSend,
    abort: vi.fn(),
  }
  const streamQueue: any[] = []
  class MockAgentSession {
    _protocol = mockProtocol
    async send(payload: any) { return mockProtocol.send(payload) }
    subscribe(cb: any) { return mockProtocol.subscribe(cb) }
    async abort() { return mockProtocol.abort() }
    get events() { return mockProtocol.events }
    async *sendStream(payload: any) {
      await mockProtocol.send(payload)
      while (streamQueue.length > 0) {
        const next = streamQueue.shift()
        if (next instanceof Error) throw next
        yield next
      }
    }
    async *stream() {}
  }
  const constructedConfigs: any[] = []
  const refreshAuthCalls: any[] = []
  class MockConfig {
    constructor(public readonly params: any) { constructedConfigs.push(this) }
    async initialize() {}
    async refreshAuth(authType: string, apiKey?: string) { refreshAuthCalls.push({ authType, apiKey }) }
    getGeminiClient() { return {} }
    getModel() { return this.params.model ?? 'gemini-2.5-flash' } // CI-allow-literal
    getSessionId() { return 'test-session' }
    getMcpServers() { return this.params.mcpServers }
  }
  class MockLegacyAgentProtocol {
    _config: any
    _events: any[] = []
    _subscribers = new Set<any>()
    constructor(deps: any) { this._config = deps.config }
    get events() { return this._events }
    subscribe(cb: any) {
      this._subscribers.add(cb)
      return () => this._subscribers.delete(cb)
    }
    async send(payload: any) {
      mockSend(payload)
      return { streamId: 'stream-1' }
    }
    async abort() {}
  }
  class MockMCPServerConfig {
    constructor(
      public command?: string, public args?: string[], public env?: Record<string, string>,
      public cwd?: string, public url?: string, public httpUrl?: string,
      public headers?: Record<string, string>, public tcp?: string,
      public type?: 'sse' | 'http',
    ) {}
  }
  return {
    Config: MockConfig,
    LegacyAgentProtocol: MockLegacyAgentProtocol,
    AgentSession: MockAgentSession,
    MCPServerConfig: MockMCPServerConfig,
    AuthType: {
      LOGIN_WITH_GOOGLE: 'oauth-personal',
      USE_GEMINI: 'gemini-api-key',
      USE_VERTEX_AI: 'vertex-ai',
      LEGACY_CLOUD_SHELL: 'cloud-shell',
      COMPUTE_ADC: 'compute-default-credentials',
      GATEWAY: 'gateway',
    },
    getAuthTypeFromEnv: () => undefined,
    mockSend,
    mockProtocol,
    mockSubscribers,
    constructedConfigs,
    streamQueue,
    refreshAuthCalls,
  }
})

describe('GeminiAgentAdapter', () => {
  it('has name "gemini"', () => {
    expect(new GeminiAgentAdapter({}).name).toBe('gemini')
  })

  it('returns gemini-prefixed supportedModels list', () => {
    const ms = new GeminiAgentAdapter({}).supportedModels()
    expect(ms.length).toBeGreaterThan(0)
    expect(ms.every(m => m.startsWith('gemini-'))).toBe(true) // CI-allow-literal
  })

  it('quota() returns healthy=true', async () => {
    const q = await new GeminiAgentAdapter({}).quota()
    expect(q.healthy).toBe(true)
  })

  it('cancel() resolves without error when no session active', async () => {
    await expect(new GeminiAgentAdapter({}).cancel()).resolves.toBeUndefined()
  })

  it('passes sessionId to Config and calls refreshAuth so ContentGenerator initializes', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.constructedConfigs.length = 0
    sdk.refreshAuthCalls.length = 0
    sdk.streamQueue.length = 0
    sdk.streamQueue.push({ type: 'agent_end', reason: 'completed' })

    for await (const _e of new GeminiAgentAdapter({}).start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
    })) { /* drain */ }

    const cfg = sdk.constructedConfigs.at(-1)
    expect(typeof cfg.params.sessionId).toBe('string')
    expect(cfg.params.sessionId.length).toBeGreaterThan(0)
    expect(sdk.refreshAuthCalls.length).toBe(1)
    expect(sdk.refreshAuthCalls[0].authType).toBe(sdk.AuthType.LOGIN_WITH_GOOGLE)
  })

  it('constructs MCPServerConfig with url + type:"http" when mcpServerUrl is set', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.constructedConfigs.length = 0
    sdk.streamQueue.length = 0
    sdk.streamQueue.push({ type: 'agent_end', reason: 'completed' })

    const adapter = new GeminiAgentAdapter({})
    for await (const _e of adapter.start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
      mcpServerUrl: 'http://127.0.0.1:1234/mcp',
    })) { /* drain */ }

    const config = sdk.constructedConfigs.at(-1)
    expect(config.params.mcpEnabled).toBe(true)
    const entry = config.params.mcpServers.chanakya
    expect(entry.url).toBe('http://127.0.0.1:1234/mcp')
    expect(entry.httpUrl).toBeUndefined()
    expect(entry.type).toBe('http')
  })

  it('omits mcpServers and disables mcpEnabled when mcpServerUrl is undefined', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.constructedConfigs.length = 0
    sdk.streamQueue.length = 0
    sdk.streamQueue.push({ type: 'agent_end', reason: 'completed' })

    const adapter = new GeminiAgentAdapter({})
    for await (const _e of adapter.start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
    })) { /* drain */ }

    const config = sdk.constructedConfigs.at(-1)
    expect(config.params.mcpEnabled).toBe(false)
    expect(config.params.mcpServers).toBeUndefined()
  })

  it('start() event loop: translates streamed tool_request + agent_end to tool_call + done', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.streamQueue.length = 0
    sdk.streamQueue.push(
      { type: 'tool_request', requestId: 'r1', name: 'bash', args: { command: 'echo hi' } },
      { type: 'tool_response', requestId: 'r1', name: 'bash', content: [{ type: 'text', text: 'hi' }] },
      { type: 'agent_end', reason: 'completed' },
    )

    const adapter = new GeminiAgentAdapter({})
    const events: any[] = []
    for await (const e of adapter.start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
    })) {
      events.push(e)
    }

    const types = events.map(e => e.type)
    expect(types).toEqual(['agent_init_started', 'agent_init_ok', 'tool_call', 'tool_result', 'done'])
    const toolCall = events[2]
    expect(toolCall.name).toBe('bash')
    expect(toolCall.callId).toBe('r1')
  })

  it('start() stream error after agent_init_ok yields error event, never agent_init_failed', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.streamQueue.length = 0
    // First yield a normal event, then throw to simulate a mid-stream error
    sdk.streamQueue.push(
      { type: 'tool_request', requestId: 'r1', name: 'bash', args: { command: 'echo hi' } },
      new Error('stream blew up mid-flight'),
    )

    const adapter = new GeminiAgentAdapter({})
    const events: any[] = []
    for await (const e of adapter.start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
    })) {
      events.push(e)
    }

    const types = events.map(e => e.type)
    // Must have passed init successfully
    expect(types.indexOf('agent_init_ok')).toBeGreaterThanOrEqual(0)
    // Must NOT emit agent_init_failed after a successful init
    expect(types.includes('agent_init_failed')).toBe(false)
    // Last event must be a type:error (not agent_init_failed)
    const last = events.at(-1)
    expect(last.type).toBe('error')
    expect(last.message).toBe('stream blew up mid-flight')
    expect(last.retryable).toBe(false)
  })

  it('start() emits cancelled error when signal aborts mid-stream', async () => {
    const sdk: any = await import('@google/gemini-cli-core') // CI-allow-literal
    sdk.streamQueue.length = 0
    sdk.streamQueue.push(
      { type: 'tool_request', requestId: 'r1', name: 'bash', args: {} },
      { type: 'agent_end', reason: 'completed' },
    )

    const ctrl = new AbortController()
    const adapter = new GeminiAgentAdapter({})
    const events: any[] = []
    const iter = adapter.start({
      intent: 'noop',
      model: 'gemini-2.5-flash', // CI-allow-literal
      sandboxRoot: '/tmp',
      signal: ctrl.signal,
    })
    for await (const e of iter) {
      events.push(e)
      if (e.type === 'tool_call') ctrl.abort()
    }

    const last = events.at(-1)
    expect(last.type).toBe('error')
    expect(last.message).toBe('cancelled')
    expect(last.retryable).toBe(false)
  })
})

describe('translateAgentEvent', () => {
  it('translates message (agent text) to { type: message }', () => {
    const evt = {
      type: 'message',
      role: 'agent',
      content: [{ type: 'text', text: 'hello world' }],
    }
    expect(translateAgentEvent(evt)).toEqual({ type: 'message', text: 'hello world' })
  })

  it('translates message (agent thought) to { type: thought }', () => {
    const evt = {
      type: 'message',
      role: 'agent',
      content: [{ type: 'thought', thought: 'thinking...' }],
    }
    expect(translateAgentEvent(evt)).toEqual({ type: 'thought', text: 'thinking...' })
  })

  it('translates tool_request to { type: tool_call }', () => {
    const evt = {
      type: 'tool_request',
      requestId: 'req-1',
      name: 'bash',
      args: { command: 'echo hi' },
    }
    expect(translateAgentEvent(evt)).toEqual({
      type: 'tool_call',
      name: 'bash',
      args: { command: 'echo hi' },
      callId: 'req-1',
    })
  })

  it('translates tool_response to { type: tool_result }', () => {
    const evt = {
      type: 'tool_response',
      requestId: 'req-1',
      name: 'bash',
      content: [{ type: 'text', text: 'hi' }],
    }
    const result = translateAgentEvent(evt)
    expect(result?.type).toBe('tool_result')
    expect((result as any).callId).toBe('req-1')
  })

  it('translates usage to { type: usage }', () => {
    const evt = {
      type: 'usage',
      model: 'gemini-2.5-flash', // CI-allow-literal
      inputTokens: 100,
      outputTokens: 50,
      cachedTokens: 20,
    }
    expect(translateAgentEvent(evt)).toEqual({
      type: 'usage',
      inputTokens: 100,
      outputTokens: 50,
      cachedTokens: 20,
    })
  })

  it('translates agent_end to { type: done }', () => {
    const evt = { type: 'agent_end', streamId: 's1', reason: 'completed' }
    expect(translateAgentEvent(evt)).toEqual({ type: 'done', summary: '' })
  })

  it('translates error (fatal) to { type: error }', () => {
    const evt = {
      type: 'error',
      status: 'RESOURCE_EXHAUSTED',
      message: 'quota exceeded',
      fatal: true,
    }
    const result = translateAgentEvent(evt)
    expect(result?.type).toBe('error')
    expect((result as any).retryable).toBe(false)
  })

  it('returns null for unknown event types', () => {
    expect(translateAgentEvent({ type: 'initialize', sessionId: 'x', workspace: '/', agentId: 'a' })).toBeNull()
    expect(translateAgentEvent({ type: 'agent_start', streamId: 's1' })).toBeNull()
  })
})
