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
  class MockAgentSession {
    _protocol = mockProtocol
    async send(payload: any) { return mockProtocol.send(payload) }
    subscribe(cb: any) { return mockProtocol.subscribe(cb) }
    async abort() { return mockProtocol.abort() }
    get events() { return mockProtocol.events }
    async *sendStream(payload: any) {
      const result = await mockProtocol.send(payload)
      if (!result) return
    }
    async *stream() {}
  }
  class MockConfig {
    constructor(public readonly params: any) {}
    async initialize() {}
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
    ) {}
  }
  return {
    Config: MockConfig,
    LegacyAgentProtocol: MockLegacyAgentProtocol,
    AgentSession: MockAgentSession,
    MCPServerConfig: MockMCPServerConfig,
    mockSend,
    mockProtocol,
    mockSubscribers,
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
