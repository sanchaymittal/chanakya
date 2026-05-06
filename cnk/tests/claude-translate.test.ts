/**
 * Pure-function tests for translateSDKMessage — no SDK call, no spawn.
 * Validates the wire mapping between claude-agent-sdk SDKMessage and cnk AgentEvent.
 */

import { describe, expect, it } from 'vitest'
import { translateSDKMessage } from '../src/adapters/claude.js'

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
