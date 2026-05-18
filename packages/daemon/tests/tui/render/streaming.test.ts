import { describe, it, expect } from 'vitest'
import { classifyEvent, type Classification } from '../../../src/tui/render/streaming.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

describe('classifyEvent', () => {
  const cases: Array<{ event: AgentEvent; expected: Classification }> = [
    { event: { type: 'subagent_started', agent: 'claude-code', cwd: '/tmp' } as never, expected: 'commit' },
    { event: { type: 'tool_call', name: 'ls', callId: 'c1' } as never, expected: 'commit' },
    { event: { type: 'tool_result', callId: 'c1' } as never, expected: 'commit' },
    { event: { type: 'message', text: 'hi' } as never, expected: 'commit' },
    { event: { type: 'done', summary: 'done' } as never, expected: 'commit' },
    { event: { type: 'error', message: 'boom' } as never, expected: 'commit' },
    { event: { type: 'agent_init_ok' } as never, expected: 'commit' },
    { event: { type: 'agent_init_failed', reason: 'boom' } as never, expected: 'commit' },
    { event: { type: 'thought', text: 'thinking' } as never, expected: 'tail' },
    { event: { type: 'usage' } as never, expected: 'tail' },
    { event: { type: 'agent_init_started' } as never, expected: 'tail' },
  ]

  for (const { event, expected } of cases) {
    it(`${(event as { type: string }).type} → ${expected}`, () => {
      expect(classifyEvent(event)).toBe(expected)
    })
  }

  it('unknown event types default to tail (forward-compat)', () => {
    expect(classifyEvent({ type: 'unknown_future_event' } as never)).toBe('tail')
  })
})
