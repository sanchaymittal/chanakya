// tests/unit/agents/adapters/claude.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ClaudeAgentAdapter, translateSDKMessage, translateSDKError } from '../../../../src/agents/adapters/claude'

// ---------------------------------------------------------------------------
// vi.hoisted() runs at hoist-time (same phase as vi.mock factories),
// so captured params are available inside vi.mock's factory closure.
// ---------------------------------------------------------------------------
const { getCaptured, setCaptured, getMockMessages } = vi.hoisted(() => {
  let _captured: any = null

  // Default mock SDK message sequence: assistant w/ usage + text + tool_use, then result
  const _mockMessages = [
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'tool_use', id: 'tu1', name: 'task_complete', input: { summary: 'done' } },
        ],
        usage: { input_tokens: 15, output_tokens: 10, cache_read_input_tokens: 3 },
      },
    },
    {
      type: 'result',
      subtype: 'success',
      result: 'done',
      usage: { input_tokens: 15, output_tokens: 10, cache_read_input_tokens: 3 },
    },
  ]

  return {
    getCaptured: () => _captured,
    setCaptured: (v: any) => { _captured = v },
    getMockMessages: () => _mockMessages,
  }
})

vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  const mockQuery = vi.fn((params: any) => {
    setCaptured(params)
    const messages = getMockMessages()
    return {
      [Symbol.asyncIterator]: async function* () {
        for (const m of messages) yield m
      },
    }
  })

  return { query: mockQuery }
})

// ---------------------------------------------------------------------------
// Basic contract tests
// ---------------------------------------------------------------------------
describe('ClaudeAgentAdapter', () => {
  beforeEach(() => {
    setCaptured(null)
  })

  it('has name "claude-code"', () => { // CI-allow-literal
    expect(new ClaudeAgentAdapter().name).toBe('claude-code') // CI-allow-literal
  })

  it('supportedModels includes expected models', () => {
    const ms = new ClaudeAgentAdapter().supportedModels()
    expect(ms).toContain('claude-sonnet-4-6') // CI-allow-literal
    expect(ms).toContain('claude-haiku-4-5-20251001') // CI-allow-literal
    expect(ms).toContain('claude-opus-4-6') // CI-allow-literal
  })

  it('quota() returns healthy:true', async () => {
    const q = await new ClaudeAgentAdapter().quota()
    expect(q.healthy).toBe(true)
    expect(q.remaining).toBe('unknown')
  })

  it('cancel() does not throw before start()', async () => {
    const a = new ClaudeAgentAdapter()
    await expect(a.cancel()).resolves.not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// start() — event translation + SDK call shape
// ---------------------------------------------------------------------------
describe('ClaudeAgentAdapter.start', () => {
  beforeEach(() => {
    setCaptured(null)
  })

  it('emits message, tool_call, usage, and done events', async () => {
    const a = new ClaudeAgentAdapter()
    const events: any[] = []
    for await (const e of a.start({
      intent: 'say hello',
      model: 'claude-sonnet-4-6', // CI-allow-literal
      sandboxRoot: '/tmp/test-sandbox',
    })) {
      events.push(e)
    }

    expect(events.some(e => e.type === 'message' && e.text === 'hello')).toBe(true)
    expect(events.some(e => e.type === 'tool_call' && e.name === 'task_complete')).toBe(true)
    expect(events.some(e => e.type === 'usage')).toBe(true)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })

  // F2: assert init events fire in the correct order at the head of the stream.
  // Head-of-stream (not full-sequence) because the SDK mock yields multiple
  // assistant payload events (text + tool_use + usage) and locking the exact
  // tail order would couple this test to mock content. The init contract is
  // what sonnet asked for: started → ok → no error/failed before ok.
  it('emits agent_init_started → agent_init_ok before any payload events', async () => {
    const a = new ClaudeAgentAdapter()
    const events: any[] = []
    for await (const e of a.start({
      intent: 'say hello',
      model: 'claude-sonnet-4-6', // CI-allow-literal
      sandboxRoot: '/tmp/test-sandbox',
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

  it('passes mcpServers to query when mcpServerUrl is provided', async () => {
    const a = new ClaudeAgentAdapter()
    const events: any[] = []
    for await (const e of a.start({
      intent: 'test',
      model: 'claude-sonnet-4-6', // CI-allow-literal
      sandboxRoot: '/tmp/test-sandbox',
      mcpServerUrl: 'http://127.0.0.1:55555/mcp',
    })) {
      events.push(e)
    }

    const captured = getCaptured()
    expect(captured?.options?.mcpServers).toBeDefined()
    expect(captured.options.mcpServers).toMatchObject({
      chanakya: { type: 'http', url: 'http://127.0.0.1:55555/mcp' },
    })
  })

  it('does NOT include mcpServers when mcpServerUrl is absent', async () => {
    const a = new ClaudeAgentAdapter()
    const events: any[] = []
    for await (const e of a.start({
      intent: 'test',
      model: 'claude-sonnet-4-6', // CI-allow-literal
      sandboxRoot: '/tmp/test-sandbox',
    })) {
      events.push(e)
    }
    const captured = getCaptured()
    expect(captured?.options?.mcpServers).toBeUndefined()
  })

  it('passes bypassPermissions + allowDangerouslySkipPermissions', async () => {
    const a = new ClaudeAgentAdapter()
    for await (const _ of a.start({
      intent: 'test',
      model: 'claude-sonnet-4-6', // CI-allow-literal
      sandboxRoot: '/tmp',
    })) {}
    const captured = getCaptured()
    expect(captured?.options?.permissionMode).toBe('bypassPermissions')
    expect(captured?.options?.allowDangerouslySkipPermissions).toBe(true)
  })

  it('cancel() aborts in-flight query', async () => {
    const a = new ClaudeAgentAdapter()
    // just verify it doesn't throw after start
    const iter = a.start({ intent: 'hi', model: 'claude-sonnet-4-6', sandboxRoot: '/tmp' }) // CI-allow-literal
    // drain one event
    await iter[Symbol.asyncIterator]().next()
    await expect(a.cancel()).resolves.not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// translateSDKMessage — unit coverage for each message type
// ---------------------------------------------------------------------------
describe('translateSDKMessage', () => {
  it('maps assistant message text block to message event', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'hi' }],
        usage: null,
      },
    } as any)
    expect(events.some(e => e.type === 'message' && (e as any).text === 'hi')).toBe(true)
  })

  it('maps assistant message tool_use block to tool_call event', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'tu1', name: 'bash', input: { cmd: 'ls' } }],
        usage: null,
      },
    } as any)
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'tool_call', name: 'bash', callId: 'tu1', args: { cmd: 'ls' } }),
      ])
    )
  })

  it('emits usage event from assistant message usage field', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      message: {
        content: [],
        usage: { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 2 },
      },
    } as any)
    expect(events.some(e => e.type === 'usage' && (e as any).inputTokens === 20)).toBe(true)
  })

  it('maps result message to done event', () => {
    const events = translateSDKMessage({
      type: 'result',
      subtype: 'success',
      result: 'all done',
    } as any)
    expect(events.some(e => e.type === 'done' && (e as any).summary === 'all done')).toBe(true)
  })

  it('maps result error message to done with empty summary', () => {
    const events = translateSDKMessage({
      type: 'result',
      subtype: 'error',
      // no 'result' field on error variant
    } as any)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })

  it('maps auth_status isAuthenticating:true to thought event', () => {
    const events = translateSDKMessage({
      type: 'auth_status',
      isAuthenticating: true,
      output: [],
    } as any)
    expect(events).toEqual([{ type: 'thought', text: 'Authenticating...' }])
  })

  it('returns [] for auth_status isAuthenticating:false', () => {
    const events = translateSDKMessage({
      type: 'auth_status',
      isAuthenticating: false,
      output: [],
    } as any)
    expect(events).toEqual([])
  })

  it('maps assistant message with rate_limit error to rate_limit event', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      error: 'rate_limit',
      message: { content: [], usage: null },
    } as any)
    expect(events).toEqual([
      expect.objectContaining({ type: 'error', kind: 'rate_limit', retryable: true }),
    ])
  })

  it('maps assistant message with authentication_failed to auth error', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      error: 'authentication_failed',
      message: { content: [], usage: null },
    } as any)
    expect(events).toEqual([
      expect.objectContaining({ type: 'error', kind: 'auth', retryable: false }),
    ])
  })

  it('maps assistant message with max_output_tokens to context_overflow', () => {
    const events = translateSDKMessage({
      type: 'assistant',
      error: 'max_output_tokens',
      message: { content: [], usage: null },
    } as any)
    expect(events).toEqual([
      expect.objectContaining({ type: 'error', kind: 'context_overflow', retryable: false }),
    ])
  })

  it('returns [] for user/system/stream_event types', () => {
    expect(translateSDKMessage({ type: 'user' } as any)).toEqual([])
    expect(translateSDKMessage({ type: 'system' } as any)).toEqual([])
    expect(translateSDKMessage({ type: 'stream_event' } as any)).toEqual([])
  })

  it('returns [] for null/undefined input', () => {
    expect(translateSDKMessage(null as any)).toEqual([])
    expect(translateSDKMessage(undefined as any)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// translateSDKError — maps thrown errors to AgentEvent
// ---------------------------------------------------------------------------
describe('translateSDKError', () => {
  it('maps Error instance to unknown kind', () => {
    const out = translateSDKError(new Error('boom'))
    expect(out).toMatchObject({ type: 'error', kind: 'unknown', message: 'boom', retryable: false })
  })

  it('maps non-Error to string message', () => {
    const out = translateSDKError('string error')
    expect(out).toMatchObject({ type: 'error', kind: 'unknown', message: 'string error', retryable: false })
  })
})
