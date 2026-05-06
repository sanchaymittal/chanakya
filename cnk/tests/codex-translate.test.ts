/**
 * Pure-function tests for translateThreadEvent and buildCodexStartOptions.
 * No SDK call, no spawn.
 */

import { describe, expect, it } from 'vitest'
import { translateThreadEvent, buildCodexStartOptions } from '../src/adapters/codex.js'
import type { AgentEvent } from '../src/adapter.js'

/** Helper: unwrap a single-event result. */
function single(out: AgentEvent | AgentEvent[] | null): AgentEvent | null {
  if (out === null) return null
  if (Array.isArray(out)) throw new Error(`Expected single event but got array of ${out.length}`)
  return out
}

/** Helper: unwrap a two-event [tool_call, tool_result] pair. */
function pair(out: AgentEvent | AgentEvent[] | null): [AgentEvent, AgentEvent] {
  if (!Array.isArray(out) || out.length !== 2)
    throw new Error(`Expected [tool_call, tool_result] pair but got ${JSON.stringify(out)}`)
  return [out[0], out[1]]
}

describe('translateThreadEvent', () => {
  it('thread.started → thought with thread_id in text', () => {
    const out = single(translateThreadEvent({ type: 'thread.started', thread_id: 'ses_abc' }))
    expect(out).toEqual({ type: 'thought', text: '[thread ses_abc]' })
  })

  it('item.completed agent_message → message', () => {
    const out = single(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'i1', type: 'agent_message', text: 'hello' },
    }))
    expect(out).toEqual({ type: 'message', text: 'hello' })
  })

  it('item.completed reasoning → thought', () => {
    const out = single(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'i2', type: 'reasoning', text: 'thinking...' },
    }))
    expect(out).toEqual({ type: 'thought', text: 'thinking...' })
  })

  // ── command_execution ────────────────────────────────────────────────────

  it('item.completed command_execution → [tool_call, tool_result] pair', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'cmd-1',
        type: 'command_execution',
        command: 'echo hello',
        exit_code: 0,
        output: 'hello\n',
        status: 'completed',
      },
    }))
    expect(tc).toEqual({
      type: 'tool_call',
      name: 'bash',
      args: { command: 'echo hello', exit_code: 0, status: 'completed' },
      callId: 'cmd-1',
    })
    expect(tr.type).toBe('tool_result')
    expect((tr as { callId: string }).callId).toBe('cmd-1')
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.exit_code).toBe(0)
    expect(result.output).toBe('hello\n')
    expect((tr as { isError?: boolean }).isError).toBe(false)
  })

  it('command_execution exit_code !== 0 → tool_result.isError = true (top-level)', () => {
    const [, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'cmd-2',
        type: 'command_execution',
        command: 'false',
        exit_code: 1,
        output: '',
        stderr: 'error message',
        status: 'completed',
      },
    }))
    expect((tr as { isError?: boolean }).isError).toBe(true)
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.exit_code).toBe(1)
    expect(result.stderr).toBe('error message')
  })

  it('command_execution tool_call and tool_result share same callId', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'cmd-3', type: 'command_execution', command: 'ls', exit_code: 0, status: 'completed' },
    }))
    expect((tc as { callId: string }).callId).toBe('cmd-3')
    expect((tr as { callId: string }).callId).toBe('cmd-3')
  })

  it('command_execution missing id → stable fallback callId shared by pair', () => {
    const item = { type: 'command_execution', command: 'pwd', exit_code: 0, status: 'completed' }
    const [tc, tr] = pair(translateThreadEvent({ type: 'item.completed', item }))
    expect((tc as { callId: string }).callId).toBe((tr as { callId: string }).callId)
    expect((tc as { callId: string }).callId).toMatch(/^item-[0-9a-f]+$/)
  })

  // ── file_change ──────────────────────────────────────────────────────────

  it('item.completed file_change → [tool_call, tool_result] pair', () => {
    const changes = [{ path: 'src/a.ts', kind: 'update' }]
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'fc-1', type: 'file_change', changes, status: 'completed' },
    }))
    expect(tc).toEqual({
      type: 'tool_call',
      name: 'file_change',
      args: { changes, status: 'completed' },
      callId: 'fc-1',
    })
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.status).toBe('completed')
    expect(result.files).toEqual(changes)
    expect((tr as { isError?: boolean }).isError).toBe(false)
  })

  it('file_change status=failed → tool_result.isError = true (top-level)', () => {
    const [, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'fc-2', type: 'file_change', changes: [], status: 'failed' },
    }))
    expect((tr as { isError?: boolean }).isError).toBe(true)
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.status).toBe('failed')
  })

  it('file_change tool_call and tool_result share same callId', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'fc-3', type: 'file_change', changes: [], status: 'completed' },
    }))
    expect((tc as { callId: string }).callId).toBe('fc-3')
    expect((tr as { callId: string }).callId).toBe('fc-3')
  })

  // ── mcp_tool_call ────────────────────────────────────────────────────────

  it('item.completed mcp_tool_call → [tool_call, tool_result] pair', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'mcp-1',
        type: 'mcp_tool_call',
        server: 'cnk',
        tool: 'tail',
        arguments: { subagentId: 'x', since: 0 },
        result: { events: [{ type: 'thought' }] },
        is_error: false,
        status: 'completed',
      },
    }))
    expect(tc).toEqual({
      type: 'tool_call',
      name: 'cnk.tail',
      args: { subagentId: 'x', since: 0 },
      callId: 'mcp-1',
    })
    expect((tr as { callId: string }).callId).toBe('mcp-1')
    expect((tr as { isError?: boolean }).isError).toBe(false)
  })

  it('mcp_tool_call is_error=true → tool_result.isError = true (top-level)', () => {
    const [, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'mcp-2',
        type: 'mcp_tool_call',
        server: 'fs',
        tool: 'read',
        arguments: {},
        result: { error: 'not found' },
        is_error: true,
        status: 'completed',
      },
    }))
    expect((tr as { isError?: boolean }).isError).toBe(true)
  })

  it('mcp_tool_call tool_call and tool_result share same callId', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'mcp-3',
        type: 'mcp_tool_call',
        server: 'a',
        tool: 'b',
        arguments: {},
        result: null,
        is_error: false,
      },
    }))
    expect((tc as { callId: string }).callId).toBe('mcp-3')
    expect((tr as { callId: string }).callId).toBe('mcp-3')
  })

  // ── web_search ───────────────────────────────────────────────────────────

  it('item.completed web_search → [tool_call, tool_result] pair', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: {
        id: 'ws-1',
        type: 'web_search',
        query: 'how to ship MVP',
        url: 'https://example.com',
        title: 'Ship fast',
        snippet: 'Tips for shipping MVPs quickly.',
      },
    }))
    expect(tc).toEqual({
      type: 'tool_call',
      name: 'web_search',
      args: { query: 'how to ship MVP' },
      callId: 'ws-1',
    })
    expect((tr as { callId: string }).callId).toBe('ws-1')
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.url).toBe('https://example.com')
    expect(result.title).toBe('Ship fast')
    expect(result.snippet).toBe('Tips for shipping MVPs quickly.')
    expect((tr as { isError?: boolean }).isError).toBe(false)
  })

  it('web_search tool_call and tool_result share same callId', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'ws-2', type: 'web_search', query: 'test' },
    }))
    expect((tc as { callId: string }).callId).toBe('ws-2')
    expect((tr as { callId: string }).callId).toBe('ws-2')
  })

  // ── todo_list ────────────────────────────────────────────────────────────

  it('item.completed todo_list → [tool_call, tool_result] pair (not dropped)', () => {
    const todos = [{ text: 'first', completed: true }]
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 't1', type: 'todo_list', items: todos },
    }))
    expect(tc).toEqual({
      type: 'tool_call',
      name: 'todo_list',
      args: { items: todos },
      callId: 't1',
    })
    expect((tr as { callId: string }).callId).toBe('t1')
    const result = (tr as { result: Record<string, unknown> }).result
    expect(result.todos).toEqual(todos)
    expect((tr as { isError?: boolean }).isError).toBe(false)
  })

  it('todo_list tool_call and tool_result share same callId', () => {
    const [tc, tr] = pair(translateThreadEvent({
      type: 'item.completed',
      item: { id: 't2', type: 'todo_list', items: [] },
    }))
    expect((tc as { callId: string }).callId).toBe('t2')
    expect((tr as { callId: string }).callId).toBe('t2')
  })

  // ── error ────────────────────────────────────────────────────────────────

  it('item.completed error → error event (single, not pair)', () => {
    const out = single(translateThreadEvent({
      type: 'item.completed',
      item: { id: 'e1', type: 'error', message: 'something broke' },
    }))
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'something broke',
      retryable: false,
    })
  })

  // ── turn / top-level ─────────────────────────────────────────────────────

  it('turn.completed → usage with cached_input_tokens mapped to cachedTokens', () => {
    const out = single(translateThreadEvent({
      type: 'turn.completed',
      usage: {
        input_tokens: 1234,
        output_tokens: 567,
        cached_input_tokens: 100,
        reasoning_output_tokens: 200,
      },
    }))
    expect(out).toEqual({
      type: 'usage',
      inputTokens: 1234,
      outputTokens: 567,
      cachedTokens: 100,
    })
  })

  it('turn.failed → error event', () => {
    const out = single(translateThreadEvent({
      type: 'turn.failed',
      error: { message: 'turn died' },
    }))
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'turn died',
      retryable: false,
    })
  })

  it('top-level error → error event', () => {
    const out = single(translateThreadEvent({ type: 'error', message: 'fatal' }))
    expect(out).toEqual({
      type: 'error',
      kind: 'unknown',
      message: 'fatal',
      retryable: false,
    })
  })

  it('turn.started → null (dropped)', () => {
    expect(translateThreadEvent({ type: 'turn.started' })).toBeNull()
  })

  it('item.started → null (only item.completed surfaces)', () => {
    expect(translateThreadEvent({
      type: 'item.started',
      item: { id: 'x', type: 'agent_message', text: '' },
    })).toBeNull()
  })

  it('item.updated → null (only item.completed surfaces)', () => {
    expect(translateThreadEvent({
      type: 'item.updated',
      item: { id: 'x', type: 'command_execution', command: 'echo', status: 'in_progress' },
    })).toBeNull()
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

// ── buildCodexStartOptions — sandboxMode plumbing ───────────────────────────

describe('buildCodexStartOptions — sandboxMode', () => {
  it('opts unset → sandboxMode workspace-write (regression guard)', () => {
    const result = buildCodexStartOptions()
    expect(result.sandboxMode).toBe('workspace-write')
  })

  it('opts.sandboxMode=read-only → sandboxMode read-only', () => {
    const result = buildCodexStartOptions({ sandboxMode: 'read-only' })
    expect(result.sandboxMode).toBe('read-only')
  })

  it('opts.sandboxMode=danger-full-access → sandboxMode danger-full-access', () => {
    const result = buildCodexStartOptions({ sandboxMode: 'danger-full-access' })
    expect(result.sandboxMode).toBe('danger-full-access')
  })

  it('opts.sandboxMode=workspace-write → sandboxMode workspace-write', () => {
    const result = buildCodexStartOptions({ sandboxMode: 'workspace-write' })
    expect(result.sandboxMode).toBe('workspace-write')
  })

  it('defaults: approvalPolicy never, skipGitRepoCheck false', () => {
    const result = buildCodexStartOptions()
    expect(result.approvalPolicy).toBe('never')
    expect(result.skipGitRepoCheck).toBe(false)
  })
})
