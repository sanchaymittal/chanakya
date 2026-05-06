/**
 * Pure-function tests for translateThreadEvent — no SDK call, no spawn.
 * Validates the wire mapping between Codex ThreadEvent and cnk AgentEvent.
 */

import { describe, expect, it } from 'vitest'
import { translateThreadEvent } from '../src/adapters/codex.js'

describe('translateThreadEvent', () => {
  it('thread.started → thought with thread_id in text', () => {
    const out = translateThreadEvent({ type: 'thread.started', thread_id: 'ses_abc' })
    expect(out).toEqual({ type: 'thought', text: '[thread ses_abc]' })
  })

  it('item.completed agent_message → message', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: { id: 'i1', type: 'agent_message', text: 'hello' },
    })
    expect(out).toEqual({ type: 'message', text: 'hello' })
  })

  it('item.completed reasoning → thought', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: { id: 'i2', type: 'reasoning', text: 'thinking...' },
    })
    expect(out).toEqual({ type: 'thought', text: 'thinking...' })
  })

  it('item.completed command_execution → tool_call name=bash', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'cmd-1',
        type: 'command_execution',
        command: 'echo hello',
        exit_code: 0,
        status: 'completed',
      },
    })
    expect(out).toEqual({
      type: 'tool_call',
      name: 'bash',
      args: { command: 'echo hello', exit_code: 0, status: 'completed' },
      callId: 'cmd-1',
    })
  })

  it('item.completed file_change → tool_call name=file_change', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'fc-1',
        type: 'file_change',
        changes: [{ path: 'src/a.ts', kind: 'update' }],
        status: 'completed',
      },
    })
    expect(out).toEqual({
      type: 'tool_call',
      name: 'file_change',
      args: {
        changes: [{ path: 'src/a.ts', kind: 'update' }],
        status: 'completed',
      },
      callId: 'fc-1',
    })
  })

  it('item.completed mcp_tool_call → tool_call name=<server>.<tool>', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'mcp-1',
        type: 'mcp_tool_call',
        server: 'cnk',
        tool: 'tail',
        arguments: { subagentId: 'x', since: 0 },
        status: 'completed',
      },
    })
    expect(out).toEqual({
      type: 'tool_call',
      name: 'cnk.tail',
      args: { subagentId: 'x', since: 0 },
      callId: 'mcp-1',
    })
  })

  it('item.completed web_search → tool_call name=web_search', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: { id: 'ws-1', type: 'web_search', query: 'how to ship MVP' },
    })
    expect(out).toEqual({
      type: 'tool_call',
      name: 'web_search',
      args: { query: 'how to ship MVP' },
      callId: 'ws-1',
    })
  })

  it('item.completed error → error event', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: { id: 'e1', type: 'error', message: 'something broke' },
    })
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'something broke',
      retryable: false,
    })
  })

  it('item.completed todo_list → null (dropped)', () => {
    const out = translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 't1',
        type: 'todo_list',
        items: [{ text: 'first', completed: true }],
      },
    })
    expect(out).toBeNull()
  })

  it('turn.completed → usage with cached_input_tokens mapped to cachedTokens', () => {
    const out = translateThreadEvent({
      type: 'turn.completed',
      usage: {
        input_tokens: 1234,
        output_tokens: 567,
        cached_input_tokens: 100,
        reasoning_output_tokens: 200,
      },
    })
    expect(out).toEqual({
      type: 'usage',
      inputTokens: 1234,
      outputTokens: 567,
      cachedTokens: 100,
    })
  })

  it('turn.failed → error event', () => {
    const out = translateThreadEvent({
      type: 'turn.failed',
      error: { message: 'turn died' },
    })
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'turn died',
      retryable: false,
    })
  })

  it('top-level error → error event', () => {
    const out = translateThreadEvent({ type: 'error', message: 'fatal' })
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'fatal',
      retryable: false,
    })
  })

  it('turn.started → null (dropped)', () => {
    const out = translateThreadEvent({ type: 'turn.started' })
    expect(out).toBeNull()
  })

  it('item.started → null (only item.completed surfaces)', () => {
    const out = translateThreadEvent({
      type: 'item.started',
      item: { id: 'x', type: 'agent_message', text: '' },
    })
    expect(out).toBeNull()
  })

  it('item.updated → null (only item.completed surfaces)', () => {
    const out = translateThreadEvent({
      type: 'item.updated',
      item: { id: 'x', type: 'command_execution', command: 'echo', status: 'in_progress' },
    })
    expect(out).toBeNull()
  })

  it('null / non-object input → null', () => {
    expect(translateThreadEvent(null)).toBeNull()
    expect(translateThreadEvent(undefined)).toBeNull()
    expect(translateThreadEvent('string')).toBeNull()
    expect(translateThreadEvent(42)).toBeNull()
  })

  it('unknown event type → null', () => {
    expect(translateThreadEvent({ type: 'unknown.event' })).toBeNull()
  })
})
