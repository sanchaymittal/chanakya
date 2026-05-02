// tests/unit/runtime/gemini-stream-json-parser.test.ts
import { describe, it, expect } from 'vitest'
import type { GeminiStreamJsonEvent } from '../../../src/runtime/gemini-stream-json-parser.types'
import { GeminiStreamJsonParser, translate } from '../../../src/runtime/gemini-stream-json-parser'

describe('GeminiStreamJsonEvent union', () => {
  it('accepts all six event types with discriminator', () => {
    const events: GeminiStreamJsonEvent[] = [
      { type: 'INIT', sessionId: 'abc' },
      { type: 'MESSAGE', role: 'user', content: 'hi' },
      { type: 'MESSAGE', role: 'assistant', content: 'hello' },
      { type: 'TOOL_USE', toolName: 'read_file', toolId: 't1', parameters: { path: 'a.ts' } },
      { type: 'TOOL_RESULT', toolId: 't1', status: 'success', output: 'file contents' },
      { type: 'ERROR', severity: 'warn', message: 'transient' },
      { type: 'RESULT', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } },
    ]
    expect(events).toHaveLength(7)
  })
})

describe('GeminiStreamJsonParser.feed', () => {
  it('parses single complete line', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"abc"}\n'))
    expect(events).toEqual([{ type: 'INIT', sessionId: 'abc' }])
  })

  it('buffers across chunks until newline', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"MES'))
    expect(events).toHaveLength(0)
    p.feed(Buffer.from('SAGE","role":"assistant","content":"hi"}\n'))
    expect(events).toEqual([{ type: 'MESSAGE', role: 'assistant', content: 'hi' }])
  })

  it('parses multiple events in one chunk', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"a"}\n{"type":"RESULT","status":"success"}\n'))
    expect(events).toHaveLength(2)
    expect(events[1].type).toBe('RESULT')
  })

  it('recovers JSON when prefixed by an info line without newline (Gemini MCP issue case)', () => {
    // Real-world Gemini stdout pattern observed 2026-05-02 P41-r5 dispatch:
    // a CLI info line and a JSON event glued together with no \n separator.
    const events: any[] = []
    const errors: Array<{ line: string; err: Error }> = []
    const p = new GeminiStreamJsonParser(
      e => events.push(e),
      (line, err) => errors.push({ line, err })
    )
    p.feed(Buffer.from(
      'MCP issues detected. Run /mcp list for status.{"type":"TOOL_RESULT","toolId":"t1","status":"success","output":"ok"}\n'
    ))
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('TOOL_RESULT')
    // Recovery still records the prefix as a parse-warning so operators see the issue,
    // but does NOT lose the JSON event that follows it.
    expect(errors).toHaveLength(1)
    expect(errors[0]!.line).toContain('MCP issues')
  })

  it('ignores blank lines and lines that fail to parse', () => {
    const events: any[] = []
    const errors: Array<{ line: string; err: Error }> = []
    const p = new GeminiStreamJsonParser(
      e => events.push(e),
      (line, err) => errors.push({ line, err })
    )
    p.feed(Buffer.from('\n{"type":"INIT","sessionId":"a"}\nnot-json\n{"type":"RESULT","status":"success"}\n'))
    expect(events).toHaveLength(2)
    expect(errors).toHaveLength(1)
    // Verify the callback receives a string `line` and Error instance — not the swapped
    // single-arg form (which silently captured the line as `err`).
    expect(typeof errors[0]!.line).toBe('string')
    expect(errors[0]!.err).toBeInstanceOf(Error)
  })

  it('flushes residual buffered line on `end()`', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"RESULT","status":"success"}'))  // no newline
    expect(events).toHaveLength(0)
    p.end()
    expect(events).toHaveLength(1)
  })

  it('handles CRLF line endings from Windows-style stdout', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"abc"}\r\n{"type":"RESULT","status":"success"}\r\n'))
    expect(events).toHaveLength(2)
    expect(events[0].type).toBe('INIT')
    expect(events[1].type).toBe('RESULT')
  })
})

describe('translate stream-json → session event', () => {
  it.each<[GeminiStreamJsonEvent, { type: string; payload: Record<string, unknown> } | null]>([
    // INIT returns null — harness already emits agent_started at line 153
    [{ type: 'INIT', sessionId: 'abc' }, null],
    [{ type: 'MESSAGE', role: 'assistant', content: 'planning' }, { type: 'message', payload: { role: 'assistant', content: 'planning' } }],
    // tool_call uses { tool, input } to match the existing session.append convention
    // (mcp-server.ts:34, subagent-mcp-stdio.ts:100). `tool_id` is added for joining with TOOL_RESULT.
    [{ type: 'TOOL_USE', toolName: 'read_file', toolId: 't1', parameters: { path: 'a.ts' } }, { type: 'tool_call', payload: { tool: 'read_file', tool_id: 't1', input: { path: 'a.ts' }, source: 'stream-json' } }],
    [{ type: 'TOOL_RESULT', toolId: 't1', status: 'success', output: 'ok' }, { type: 'tool_result', payload: { tool_id: 't1', status: 'success', output: 'ok', source: 'stream-json' } }],
    [{ type: 'ERROR', severity: 'warn', message: 'transient' }, { type: 'agent_error', payload: { severity: 'warn', message: 'transient', source: 'stream-json' } }],
    [{ type: 'RESULT', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } }, { type: 'task_complete', payload: { source: 'stream-json', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } } }],
    [{ type: 'RESULT', status: 'failure' }, { type: 'task_failed', payload: { reason: 'gemini RESULT.status=failure', source: 'stream-json' } }],
  ])('translate %j → %j', (input, expected) => {
    expect(translate(input)).toEqual(expected)
  })
})
