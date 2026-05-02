import { describe, it, expect } from 'vitest'
import type { AgentEvent, ModelId, QuotaState } from '../../../src/agents/adapter'

describe('AgentEvent union', () => {
  it('discriminates on `type`', () => {
    const events: AgentEvent[] = [
      { type: 'thought', text: 'planning' },
      { type: 'tool_call', name: 'read_file', args: { path: 'a.ts' }, callId: '1' },
      { type: 'tool_result', callId: '1', result: 'ok' },
      { type: 'message', text: 'hello' },
      { type: 'usage', inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
      { type: 'done', summary: 'finished' },
      { type: 'error', kind: 'rate_limit', message: 'slow down', retryable: true, retryAfterMs: 1000 },
    ]
    expect(events).toHaveLength(7)
    for (const e of events) {
      switch (e.type) {
        case 'thought': expect(typeof e.text).toBe('string'); break
        case 'tool_call': expect(typeof e.name).toBe('string'); break
        case 'tool_result': expect(typeof e.callId).toBe('string'); break
        case 'message': expect(typeof e.text).toBe('string'); break
        case 'usage': expect(typeof e.inputTokens).toBe('number'); break
        case 'done': expect(typeof e.summary).toBe('string'); break
        case 'error': expect(typeof e.kind).toBe('string'); break
      }
    }
  })

  it('ModelId is string-tagged', () => {
    const m: ModelId = 'opencode:anthropic/claude-sonnet-4-5'
    expect(m).toContain(':')
  })

  it('QuotaState has remaining + healthy', () => {
    const q: QuotaState = { remaining: 'unknown', healthy: true }
    expect(q.healthy).toBe(true)
  })
})
