/**
 * Pure-function tests for translateGeminiEvent — no CLI call, no spawn.
 * Validates the wire mapping between real Gemini stream-json events and cnk
 * AgentEvent. Event shapes verified against gemini 0.38.1 on 2026-05-06.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  translateGeminiEvent,
  makeGeminiTranslator,
  terminateChildWithGrace,
  BoundedTextBuffer,
  GeminiStreamJsonParser,
} from '../src/adapters/gemini.js'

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

  it('tool_result status:error → tool_result only (no session-terminal error)', () => {
    // Model must be able to recover from a failed tool call. Emitting a
    // session-level `error` event terminates the entire run on first tool
    // failure, which is wrong — Gemini designs tool_result(error) for
    // model-side recovery.
    const events = translateGeminiEvent({
      type: 'tool_result',
      tool_id: 'write_file_1',
      status: 'error',
      output: 'Path not in workspace',
      error: { type: 'invalid_tool_params', message: 'Path not in workspace' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'tool_result',
      callId: 'write_file_1',
      result: {
        status: 'error',
        output: 'Path not in workspace',
        error: { type: 'invalid_tool_params', message: 'Path not in workspace' },
      },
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
        sessionLevel: true,
        inputTokens: 120,
        outputTokens: 45,
        cachedTokens: 60,
        cacheCreationInputTokens: 0,
        ephemeral5mInputTokens: 0,
        ephemeral1hInputTokens: 0,
        costUsd: 0,
        serviceTier: 'free-oauth',
      },
      { type: 'done', summary: '' },
    ])
  })

  it('result with non-success status → usage + error (terminal)', () => {
    // status='error'/'failure'/'cancelled' must surface as a terminal `error`
    // event so the orchestrator can distinguish failure from success. The
    // prior behavior (done with summary='status=X') silently misclassified
    // failures as successful completion.
    const events = translateGeminiEvent({
      type: 'result',
      status: 'failure',
    })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ type: 'usage' })
    expect(events[1]).toMatchObject({
      type: 'error',
      message: 'gemini result status=failure',
      retryable: false,
    })
  })

  it('result with status=error → usage + error (terminal)', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'error' })
    expect(events[1]).toMatchObject({ type: 'error', retryable: false })
  })

  it('result with error details preserves provider message', () => {
    const events = translateGeminiEvent({
      type: 'result',
      status: 'error',
      error: { type: 'auth', message: 'OAuth token expired' },
    })
    expect(events[1]).toMatchObject({
      type: 'error',
      kind: 'auth',
      message: 'gemini result status=error: OAuth token expired',
      retryable: false,
    })
  })

  it('classifies provider model-not-found errors separately from unknown errors', () => {
    const events = translateGeminiEvent({
      type: 'result',
      status: 'error',
      error: { message: '[API Error: Requested entity was not found.]' },
    })
    expect(events[1]).toMatchObject({
      type: 'error',
      kind: 'model_not_found',
      message: 'gemini result status=error: [API Error: Requested entity was not found.]',
      retryable: false,
    })
  })

  it('result with status=success → usage + done (no regression)', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'success' })
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('result without stats → usage with zeros', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'success' })
    expect(events[0]).toEqual({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheCreationInputTokens: 0,
      ephemeral5mInputTokens: 0,
      ephemeral1hInputTokens: 0,
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
  })

  it('returns [] for null', () => {
    expect(translateGeminiEvent(null)).toEqual([])
  })

  it('returns [] for unknown type', () => {
    expect(translateGeminiEvent({ type: 'UNKNOWN' })).toEqual([])
  })
})

describe('terminateChildWithGrace', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function fakeChild(opts: { ignoreSigterm: boolean }) {
    const calls: string[] = []
    let closed = false
    let closeHandler: (() => void) | null = null
    return {
      get killed() {
        return closed
      },
      kill(signal: string): boolean {
        calls.push(signal)
        if (signal === 'SIGKILL' || (signal === 'SIGTERM' && !opts.ignoreSigterm)) {
          closed = true
          if (closeHandler) {
            const h = closeHandler
            closeHandler = null
            queueMicrotask(h)
          }
        }
        return true
      },
      once(event: string, cb: () => void): void {
        if (event === 'close') closeHandler = cb
      },
      _calls: calls,
    }
  }

  it('SIGTERM only when child exits within grace', async () => {
    const child = fakeChild({ ignoreSigterm: false })
    terminateChildWithGrace(child as any, 5000)
    await vi.runAllTimersAsync()
    expect(child._calls).toEqual(['SIGTERM'])
  })

  it('escalates to SIGKILL after grace if child ignores SIGTERM', async () => {
    const child = fakeChild({ ignoreSigterm: true })
    terminateChildWithGrace(child as any, 5000)
    expect(child._calls).toEqual(['SIGTERM'])
    await vi.advanceTimersByTimeAsync(4999)
    expect(child._calls).toEqual(['SIGTERM'])
    await vi.advanceTimersByTimeAsync(1)
    expect(child._calls).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it('no-op when child already killed', () => {
    const child = fakeChild({ ignoreSigterm: false })
    child.kill('SIGTERM')
    child._calls.length = 0
    terminateChildWithGrace(child as any, 5000)
    expect(child._calls).toEqual([])
  })
})

describe('BoundedTextBuffer', () => {
  it('keeps content under cap untouched', () => {
    const buf = new BoundedTextBuffer(100)
    buf.push('hello ')
    buf.push('world')
    expect(buf.text()).toBe('hello world')
  })

  it('drops oldest bytes when cap exceeded (trims head chunk)', () => {
    const buf = new BoundedTextBuffer(10)
    buf.push('aaaa') // 4 bytes total
    buf.push('bbbb') // 8 bytes total
    buf.push('cccc') // 12 -> trim head 'aaaa' by 2 -> 'aa' + 'bbbb' + 'cccc'
    expect(buf.text()).toBe('aabbbbcccc')
    expect(buf.bytes()).toBeLessThanOrEqual(10)
  })

  it('evicts entire chunk when overflow >= chunk size', () => {
    const buf = new BoundedTextBuffer(8)
    buf.push('aaaa') // 4
    buf.push('bbbb') // 8
    buf.push('cccccccc') // 16 -> evict aaaa (-4=12), trim bbbb by 4 → 'bbbb' becomes ''/dropped
    expect(buf.bytes()).toBeLessThanOrEqual(8)
    expect(buf.text().endsWith('cccccccc')).toBe(true)
  })

  it('drops a single oversize chunk down to a tail of cap bytes', () => {
    const buf = new BoundedTextBuffer(4)
    buf.push('xxxxxxxxxx') // 10 bytes, cap 4
    expect(buf.text().length).toBeLessThanOrEqual(4)
  })

  it('reports total stored bytes', () => {
    const buf = new BoundedTextBuffer(100)
    buf.push('abc')
    expect(buf.bytes()).toBe(3)
  })
})

// ─── finding #7: status case-normalisation ────────────────────────────────────
describe('translateGeminiEvent — result status case normalisation', () => {
  it('status SUCCESS (uppercase) → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'SUCCESS' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('status Success (mixed case) → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'Success' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('status ok → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'ok' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('status OK → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'OK' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('status completed → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'completed' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })

  it('status COMPLETED → usage + done', () => {
    const events = translateGeminiEvent({ type: 'result', status: 'COMPLETED' })
    expect(events).toHaveLength(2)
    expect(events[1]).toEqual({ type: 'done', summary: '' })
  })
})

// ─── finding #6: usage-only result (missing/empty status) ─────────────────────
describe('translateGeminiEvent — usage-only result', () => {
  it('result with empty status → usage only (no done, no error)', () => {
    const events = translateGeminiEvent({ type: 'result', status: '' })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'usage' })
  })

  it('result with missing status → usage only', () => {
    const events = translateGeminiEvent({ type: 'result' })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'usage' })
  })
})

// ─── finding #2: brace-recovery rejects garbage (no valid `type` enum) ────────
describe('GeminiStreamJsonParser — brace-recovery type validation', () => {
  it('garbage fragment {"foo":"bar"} rejected, does not call onEvent', () => {
    const events: unknown[] = []
    const errors: string[] = []
    const parser = new GeminiStreamJsonParser(
      (evt) => events.push(evt),
      (line) => errors.push(line),
    )
    parser.feed('PREFIX{"foo":"bar"}\n')
    parser.end()
    expect(events).toHaveLength(0)
    expect(errors).toHaveLength(1)
  })

  it('garbage fragment with unknown type string rejected', () => {
    const events: unknown[] = []
    const errors: string[] = []
    const parser = new GeminiStreamJsonParser(
      (evt) => events.push(evt),
      (line) => errors.push(line),
    )
    parser.feed('GARBAGE{"type":"totally_unknown_type","x":1}\n')
    parser.end()
    expect(events).toHaveLength(0)
    expect(errors).toHaveLength(1)
  })

  it('valid recovered event (known type) still accepted', () => {
    const events: unknown[] = []
    const parser = new GeminiStreamJsonParser(
      (evt) => events.push(evt),
    )
    parser.feed('GARBAGE{"type":"init","session_id":"s1"}\n')
    parser.end()
    // init emits no AgentEvent but parser should NOT error
    expect(events).toHaveLength(1) // raw event received by parser
  })
})

describe('makeGeminiTranslator', () => {
  it('returns a translator with translate() and getState()', () => {
    const t = makeGeminiTranslator()
    expect(typeof t.translate).toBe('function')
    expect(typeof t.getState).toBe('function')
    expect(t.getState()).toEqual({ lastAssistantText: '' })
  })

  it('captures init.session_id + init.model into state', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'init',
      session_id: 'sess-abc',
      model: 'auto-gemini-3',
    })
    expect(out).toEqual([])
    expect(t.getState()).toEqual({
      sessionId: 'sess-abc',
      modelFromInit: 'auto-gemini-3',
      lastAssistantText: '',
    })
  })

  it('non-delta assistant message replaces lastAssistantText (final-recap shape)', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'assistant', content: 'partial', delta: true })
    t.translate({ type: 'message', role: 'assistant', content: 'final answer' })
    expect(t.getState().lastAssistantText).toBe('final answer')
  })

  it('concatenates delta:true assistant chunks into lastAssistantText', () => {
    // Live-observed gemini SDK shape: assistant turn arrives as multiple
    // streaming chunks (no final-recap). Prior bug = last-write-wins truncated
    // multi-chunk responses to the last fragment.
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'assistant', content: 'Hello! I am ready to', delta: true })
    t.translate({
      type: 'message',
      role: 'assistant',
      content: ' help with the chanakya agentic OS. I have reviewed',
      delta: true,
    })
    t.translate({
      type: 'message',
      role: 'assistant',
      content: ' conventions.\n\nHow can I assist you today?',
      delta: true,
    })
    expect(t.getState().lastAssistantText).toBe(
      'Hello! I am ready to help with the chanakya agentic OS. I have reviewed conventions.\n\nHow can I assist you today?',
    )
  })

  it('non-delta after delta chunks replaces (final-recap shape, defensive)', () => {
    // If gemini ever emits chunks followed by a non-delta final containing
    // the full text, the final replaces (avoid double-counting).
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'assistant', content: 'partial 1', delta: true })
    t.translate({ type: 'message', role: 'assistant', content: 'partial 2', delta: true })
    t.translate({ type: 'message', role: 'assistant', content: 'partial 1 partial 2' })
    expect(t.getState().lastAssistantText).toBe('partial 1 partial 2')
  })

  it('does NOT update lastAssistantText for user or system messages', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'user', content: 'prompt' })
    t.translate({ type: 'message', role: 'system', content: 'system note' })
    expect(t.getState().lastAssistantText).toBe('')
  })
})

describe('makeGeminiTranslator > result event integration', () => {
  it('emits session-level usage + done with populated summary on success', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'init', session_id: 'sess-1', model: 'auto-gemini-3' })
    t.translate({ type: 'message', role: 'assistant', content: 'pong-from-cap' })
    const out = t.translate({
      type: 'result',
      status: 'success',
      stats: {
        total_tokens: 20884,
        input_tokens: 20299,
        output_tokens: 33,
        cached: 0,
        duration_ms: 5883,
        tool_calls: 0,
        models: {
          'gemini-2.5-flash-lite': { input_tokens: 761 },
          'gemini-3-flash-preview': { input_tokens: 19538 },
        },
      },
    })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 20299,
      outputTokens: 33,
      durationMs: 5883,
      numTurns: 0,
      model: 'gemini-3-flash-preview',
      sessionId: 'sess-1',
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
    expect(out[1]).toEqual({ type: 'done', summary: 'pong-from-cap' })
  })

  it('emits usage + error when status non-success', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'init', session_id: 's', model: 'auto' })
    t.translate({ type: 'message', role: 'assistant', content: 'partial' })
    const out = t.translate({
      type: 'result',
      status: 'failure',
      stats: { input_tokens: 10, output_tokens: 1, cached: 0 },
    })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ type: 'usage', sessionLevel: true })
    expect(out[1]).toMatchObject({ type: 'error', message: 'gemini result status=failure' })
  })

  it('emits usage only when status missing (legacy compat)', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'result',
      status: '',
      stats: { input_tokens: 5, output_tokens: 1, cached: 0 },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ type: 'usage', sessionLevel: true })
  })

  it('done.summary is empty string when no assistant message arrived before result', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'result',
      status: 'success',
      stats: { input_tokens: 1, output_tokens: 0, cached: 0 },
    })
    const done = out.find((e) => e.type === 'done')
    expect(done).toEqual({ type: 'done', summary: '' })
  })
})
