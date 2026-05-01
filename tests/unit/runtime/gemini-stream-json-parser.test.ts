// tests/unit/runtime/gemini-stream-json-parser.test.ts
import { describe, it, expect } from 'vitest'
import type { GeminiStreamJsonEvent } from '../../../src/runtime/gemini-stream-json-parser.types'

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
