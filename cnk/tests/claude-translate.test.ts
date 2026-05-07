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

// ── translateSDKMessage — usage event shape (Step B) ────────────────────────

describe('translateSDKMessage — assistant usage event', () => {
  it('assistant w/ usage emits ONE usage event tagged with messageId + rich fields', () => {
    const msg = {
      type: 'assistant',
      message: {
        id: 'msg_01abc',
        model: 'claude-sonnet-4-6',
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 12,
          output_tokens: 100,
          cache_read_input_tokens: 50_000,
          cache_creation_input_tokens: 8000,
          cache_creation: {
            ephemeral_5m_input_tokens: 6000,
            ephemeral_1h_input_tokens: 2000,
          },
          service_tier: 'standard',
        },
        content: [],
      },
    }
    const events = translateSDKMessage(msg)
    const usage = events.filter((e) => e.type === 'usage')
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({
      type: 'usage',
      messageId: 'msg_01abc',
      model: 'claude-sonnet-4-6',
      stopReason: 'end_turn',
      inputTokens: 12,
      outputTokens: 100,
      cachedTokens: 50_000,
      cacheCreationInputTokens: 8000,
      ephemeral5mInputTokens: 6000,
      ephemeral1hInputTokens: 2000,
      serviceTier: 'standard',
    })
  })
})

describe('translateSDKMessage — message_start (no stop_reason) usage shape', () => {
  it('assistant w/o stop_reason emits usage WITHOUT stopReason — dedup gate skips this', () => {
    const msg = {
      type: 'assistant',
      message: {
        id: 'msg_01start',
        model: 'claude-sonnet-4-6',
        stop_reason: null,
        usage: {
          input_tokens: 3,
          output_tokens: 0,
          cache_read_input_tokens: 11531,
          cache_creation_input_tokens: 17537,
          cache_creation: {
            ephemeral_5m_input_tokens: 0,
            ephemeral_1h_input_tokens: 17537,
          },
          service_tier: 'standard',
        },
        content: [],
      },
    }
    const events = translateSDKMessage(msg)
    const usage = events.filter((e) => e.type === 'usage')
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({
      type: 'usage',
      messageId: 'msg_01start',
      outputTokens: 0,
    })
    // stopReason MUST be undefined for message_start so the start() loop's
    // `if (!evt.stopReason) continue` gate skips it and waits for message_stop.
    expect((usage[0] as { stopReason?: string }).stopReason).toBeUndefined()
  })
})

describe('translateSDKMessage — result message no longer emits usage (dedup fix)', () => {
  it('result w/ usage emits done ONLY, no usage event', () => {
    const msg = {
      type: 'result',
      result: 'final summary text',
      usage: {
        input_tokens: 1,
        output_tokens: 50,
        cache_read_input_tokens: 100_000,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5000 },
      },
    }
    const events = translateSDKMessage(msg)
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(0)
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1)
    expect(events[0]).toEqual({ type: 'done', summary: 'final summary text' })
  })
})
