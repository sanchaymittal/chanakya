/**
 * Pure-function tests for translateSDKMessage and buildClaudeQueryOptions.
 * No SDK call, no spawn.
 */

import { describe, expect, it } from 'vitest'
import { translateSDKMessage, buildClaudeQueryOptions } from '../src/adapters/claude.js'

describe('translateSDKMessage — user message / tool_result blocks', () => {
  it('single tool_result block → one cnk tool_result event', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_abc123',
            content: 'ls output here',
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({
      type: 'tool_result',
      callId: 'call_abc123',
      result: 'ls output here',
      isError: false,
    })
  })

  it('multi-block user message (text + tool_result + tool_result) → 3 ordered events', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'text',
            text: 'here are the results',
          },
          {
            type: 'tool_result',
            tool_use_id: 'call_111',
            content: 'result one',
            is_error: false,
          },
          {
            type: 'tool_result',
            tool_use_id: 'call_222',
            content: 'result two',
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(3)
    expect(events[0]).toEqual({ type: 'message', text: 'here are the results' })
    expect(events[1]).toEqual({
      type: 'tool_result',
      callId: 'call_111',
      result: 'result one',
      isError: false,
    })
    expect(events[2]).toEqual({
      type: 'tool_result',
      callId: 'call_222',
      result: 'result two',
      isError: false,
    })
  })

  it('is_error: true block → isError: true in emitted event', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_err',
            content: 'command not found',
            is_error: true,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'tool_result',
      callId: 'call_err',
      isError: true,
    })
  })

  it('tool_result block with array content → result is the array', () => {
    const contentArray = [{ type: 'text', text: 'output line 1' }]
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_arr',
            content: contentArray,
            is_error: false,
          },
        ],
      },
    }
    const events = translateSDKMessage(msg)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'tool_result',
      callId: 'call_arr',
      result: contentArray,
      isError: false,
    })
  })
})

// ── buildClaudeQueryOptions — permissionMode plumbing ───────────────────────

describe('buildClaudeQueryOptions — permissionMode', () => {
  const baseArgs = { cwd: '/tmp/test', model: undefined as string | undefined }

  it('opts unset → bypassPermissions + allowDangerouslySkipPermissions true (regression guard)', () => {
    const result = buildClaudeQueryOptions({}, baseArgs)
    expect(result.permissionMode).toBe('bypassPermissions')
    expect(result.allowDangerouslySkipPermissions).toBe(true)
  })

  it('opts.permissionMode=bypassPermissions → allowDangerouslySkipPermissions true', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'bypassPermissions' }, baseArgs)
    expect(result.permissionMode).toBe('bypassPermissions')
    expect(result.allowDangerouslySkipPermissions).toBe(true)
  })

  it('opts.permissionMode=plan → permissionMode plan, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'plan' }, baseArgs)
    expect(result.permissionMode).toBe('plan')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('opts.permissionMode=acceptEdits → permissionMode acceptEdits, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'acceptEdits' }, baseArgs)
    expect(result.permissionMode).toBe('acceptEdits')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('opts.permissionMode=default → permissionMode default, allowDangerouslySkipPermissions false', () => {
    const result = buildClaudeQueryOptions({ permissionMode: 'default' }, baseArgs)
    expect(result.permissionMode).toBe('default')
    expect(result.allowDangerouslySkipPermissions).toBe(false)
  })

  it('cwd and model forwarded from args', () => {
    const result = buildClaudeQueryOptions({}, { cwd: '/my/dir', model: 'claude-haiku-4-5-20251001' })
    expect(result.cwd).toBe('/my/dir')
    expect(result.model).toBe('claude-haiku-4-5-20251001')
  })

  it('model defaults to claude-sonnet-4-6 when args.model undefined', () => {
    const result = buildClaudeQueryOptions({}, { cwd: '/tmp', model: undefined })
    expect(result.model).toBe('claude-sonnet-4-6')
  })
})
