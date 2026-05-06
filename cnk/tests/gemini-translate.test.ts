/**
 * Pure-function tests for translateGeminiEvent — no CLI call, no spawn.
 * Validates the wire mapping between Gemini stream-json events and cnk AgentEvent.
 */

import { describe, expect, it } from 'vitest'
import { translateGeminiEvent } from '../src/adapters/gemini.js'

describe('translateGeminiEvent', () => {
  it('INIT → []', () => {
    expect(
      translateGeminiEvent({ type: 'INIT', sessionId: 'session-1' }),
    ).toEqual([])
  })

  it('MESSAGE → message for assistant and thought for non-assistant roles', () => {
    expect(
      translateGeminiEvent({
        type: 'MESSAGE',
        role: 'assistant',
        content: 'hello from gemini',
      }),
    ).toEqual([{ type: 'message', text: 'hello from gemini' }])

    expect(
      translateGeminiEvent({
        type: 'MESSAGE',
        role: 'system',
        content: 'internal note',
      }),
    ).toEqual([{ type: 'thought', text: 'internal note' }])
  })

  it('TOOL_USE → tool_call', () => {
    expect(
      translateGeminiEvent({
        type: 'TOOL_USE',
        toolName: 'bash',
        toolId: 'tool-1',
        parameters: { command: 'pwd' },
      }),
    ).toEqual([
      {
        type: 'tool_call',
        name: 'bash',
        args: { command: 'pwd' },
        callId: 'tool-1',
      },
    ])
  })

  it('TOOL_RESULT → tool_result', () => {
    expect(
      translateGeminiEvent({
        type: 'TOOL_RESULT',
        toolId: 'tool-1',
        status: 'success',
        output: 'ok',
      }),
    ).toEqual([
      {
        type: 'tool_result',
        callId: 'tool-1',
        result: { status: 'success', output: 'ok' },
      },
    ])
  })

  it('ERROR → error event', () => {
    expect(
      translateGeminiEvent({
        type: 'ERROR',
        severity: 'error',
        message: 'fatal issue',
      }),
    ).toEqual([
      {
        type: 'error',
        kind: 'unknown',
        message: 'fatal issue',
        retryable: false,
      },
    ])
  })

  it('RESULT → usage and done', () => {
    expect(
      translateGeminiEvent({
        type: 'RESULT',
        status: 'success',
        summary: 'task complete',
        stats: {
          inputTokens: 123,
          outputTokens: 45,
          cachedTokens: 6,
        },
      }),
    ).toEqual([
      {
        type: 'usage',
        inputTokens: 123,
        outputTokens: 45,
        cachedTokens: 6,
      },
      {
        type: 'done',
        summary: 'task complete',
      },
    ])
  })

  it('returns [] for null', () => {
    expect(translateGeminiEvent(null)).toEqual([])
  })

  it('returns [] for unknown type', () => {
    expect(translateGeminiEvent({ type: 'UNKNOWN' })).toEqual([])
  })
})
