/**
 * Pure-function tests for translateGeminiEvent — no CLI call, no spawn.
 * Validates the wire mapping between real Gemini stream-json events and cnk
 * AgentEvent. Event shapes verified against gemini 0.38.1 on 2026-05-06.
 */

import { describe, expect, it } from 'vitest'
import { translateGeminiEvent } from '../src/adapters/gemini.js'

describe('translateGeminiEvent', () => {
  it('init → []', () => {
    expect(
      translateGeminiEvent({
        type: 'init',
        session_id: 'session-1',
        model: 'auto-gemini-3',
      }),
    ).toEqual([])
  })

  it('message role:assistant → message event (delta or non-delta)', () => {
    expect(
      translateGeminiEvent({
        type: 'message',
        role: 'assistant',
        content: 'hello from gemini',
      }),
    ).toEqual([{ type: 'message', text: 'hello from gemini' }])

    expect(
      translateGeminiEvent({
        type: 'message',
        role: 'assistant',
        content: 'streaming chunk',
        delta: true,
      }),
    ).toEqual([{ type: 'message', text: 'streaming chunk' }])
  })

  it('message role:system → thought event', () => {
    expect(
      translateGeminiEvent({
        type: 'message',
        role: 'system',
        content: 'internal note',
      }),
    ).toEqual([{ type: 'thought', text: 'internal note' }])
  })

  it('message role:user → [] (prompt echo, not user-facing)', () => {
    expect(
      translateGeminiEvent({
        type: 'message',
        role: 'user',
        content: 'do the thing',
      }),
    ).toEqual([])
  })

  it('message with empty content → []', () => {
    expect(
      translateGeminiEvent({
        type: 'message',
        role: 'assistant',
        content: '',
      }),
    ).toEqual([])
  })

  it('tool_use → tool_call (snake_case fields)', () => {
    expect(
      translateGeminiEvent({
        type: 'tool_use',
        tool_name: 'write_file',
        tool_id: 'write_file_1778034840196_0',
        parameters: { file_path: '/x.txt', content: 'hi' },
      }),
    ).toEqual([
      {
        type: 'tool_call',
        name: 'write_file',
        args: { file_path: '/x.txt', content: 'hi' },
        callId: 'write_file_1778034840196_0',
      },
    ])
  })

  it('tool_use without tool_name → []', () => {
    expect(
      translateGeminiEvent({
        type: 'tool_use',
        tool_id: 't-1',
        parameters: {},
      }),
    ).toEqual([])
  })

  it('tool_result status:success → tool_result', () => {
    expect(
      translateGeminiEvent({
        type: 'tool_result',
        tool_id: 'write_file_1',
        status: 'success',
      }),
    ).toEqual([
      {
        type: 'tool_result',
        callId: 'write_file_1',
        result: { status: 'success', output: undefined },
      },
    ])
  })

  it('tool_result status:error → tool_result + error event', () => {
    const events = translateGeminiEvent({
      type: 'tool_result',
      tool_id: 'write_file_1',
      status: 'error',
      output: 'Path not in workspace',
      error: { type: 'invalid_tool_params', message: 'Path not in workspace' },
    })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ type: 'tool_result', callId: 'write_file_1' })
    expect(events[1]).toMatchObject({
      type: 'error',
      message: 'Path not in workspace',
      retryable: false,
    })
  })

  it('result → usage and done (snake_case stats)', () => {
    expect(
      translateGeminiEvent({
        type: 'result',
        status: 'success',
        stats: {
          total_tokens: 168,
          input_tokens: 120,
          output_tokens: 45,
          cached: 60,
        },
      }),
    ).toEqual([
      {
        type: 'usage',
        inputTokens: 120,
        outputTokens: 45,
        cachedTokens: 60,
      },
      { type: 'done', summary: '' },
    ])
  })

  it('result with non-success status → done.summary reflects status', () => {
    const events = translateGeminiEvent({
      type: 'result',
      status: 'failure',
    })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: 'status=failure' })
  })

  it('result without stats → usage with zeros', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'success' })
    expect(events[0]).toEqual({
      type: 'usage',
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
    })
  })

  it('returns [] for null', () => {
    expect(translateGeminiEvent(null)).toEqual([])
  })

  it('returns [] for unknown type', () => {
    expect(translateGeminiEvent({ type: 'UNKNOWN' })).toEqual([])
  })
})
