import { describe, it, expect, vi } from 'vitest'
import { CodexAgentAdapter, translateThreadEvent } from '../../../../src/agents/adapters/codex'

// ---------------------------------------------------------------------------
// Task 2: name + supportedModels
// ---------------------------------------------------------------------------
describe('CodexAgentAdapter', () => {
  it('has name "codex"', () => {
    expect(new CodexAgentAdapter({}).name).toBe('codex')
  })
  it('supports gpt-5 + gpt-4.1', () => {
    const ms = new CodexAgentAdapter({}).supportedModels()
    expect(ms).toContain('gpt-5') // CI-allow-literal
    expect(ms).toContain('gpt-4.1') // CI-allow-literal
  })
})

// ---------------------------------------------------------------------------
// SDK mock — fresh generator per runStreamed call so multiple tests don't
// share a consumed async iterator.
// ---------------------------------------------------------------------------
vi.mock('@openai/codex-sdk', () => { // CI-allow-literal
  function makeEventsGen() {
    return (async function* () {
      yield { type: 'thread.started', thread_id: 'thr-1' }
      yield { type: 'item.completed', item: { type: 'agent_message', id: 'i1', text: 'hello' } }
      yield {
        type: 'turn.completed',
        usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5, reasoning_output_tokens: 0 },
      }
    })()
  }

  class MockCodex {
    startThread() {
      return {
        id: 'thr-1',
        runStreamed: vi.fn(async () => ({ events: makeEventsGen() })),
      }
    }
  }

  return { Codex: MockCodex, Thread: class MockThread {} }
})

// ---------------------------------------------------------------------------
// Task 3: start() drives Thread.runStreamed + translates events
// ---------------------------------------------------------------------------
describe('CodexAgentAdapter.start', () => {
  it('opens a thread and emits message + usage + done events', async () => {
    const a = new CodexAgentAdapter({ apiKey: 'sk-test' }) // CI-allow-literal
    const events: any[] = []
    for await (const e of a.start({
      intent: 'add hello.ts',
      model: 'gpt-5', // CI-allow-literal
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.some(e => e.type === 'message' && e.text === 'hello')).toBe(true)
    expect(events.some(e => e.type === 'usage' && e.inputTokens === 10)).toBe(true)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })

  // F2: full-sequence equality, mirrors tests/unit/agents/adapters/gemini.test.ts.
  // Codex mock is fully deterministic (fixed event generator at module scope),
  // so we assert the exact ordered sequence rather than head-of-stream only.
  it('emits the full ordered sequence agent_init_started → agent_init_ok → … → done', async () => {
    const a = new CodexAgentAdapter({ apiKey: 'sk-test' }) // CI-allow-literal
    const events: any[] = []
    for await (const e of a.start({
      intent: 'noop',
      model: 'gpt-5', // CI-allow-literal
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    const types = events.map(e => e.type)
    expect(types).toEqual([
      'agent_init_started',
      'agent_init_ok',
      'thought',     // thread.started → [thread thr-1]
      'message',     // agent_message → 'hello'
      'usage',       // turn.completed → token tally
      'done',        // synthesized after stream exhausts
    ])
  })
})

// ---------------------------------------------------------------------------
// Task 4: translateThreadEvent — ThreadItem subtypes
// ---------------------------------------------------------------------------
describe('translateThreadEvent — ThreadItem subtypes', () => {
  it.each([
    [
      { type: 'item.completed', item: { type: 'command_execution', id: 'c1', command: 'ls', exit_code: 0 } },
      { type: 'tool_call', name: 'bash', args: { command: 'ls', exit_code: 0 }, callId: 'c1' },
    ],
    [
      { type: 'item.completed', item: { type: 'file_change', id: 'c2', changes: [{ path: 'a.ts', kind: 'add' }] } },
      { type: 'tool_call', name: 'file_change', args: { changes: [{ path: 'a.ts', kind: 'add' }] }, callId: 'c2' },
    ],
    [
      {
        type: 'item.completed',
        item: { type: 'mcp_tool_call', id: 'c3', server: 'chanakya', tool: 'read_file', arguments: { path: 'a.ts' } },
      },
      { type: 'tool_call', name: 'chanakya.read_file', args: { path: 'a.ts' }, callId: 'c3' },
    ],
    [
      { type: 'item.completed', item: { type: 'web_search', id: 'c4', query: 'foo' } },
      { type: 'tool_call', name: 'web_search', args: { query: 'foo' }, callId: 'c4' },
    ],
    [
      { type: 'item.completed', item: { type: 'reasoning', id: 'c5', text: 'planning' } },
      { type: 'thought', text: 'planning' },
    ],
    [
      { type: 'item.completed', item: { type: 'agent_message', id: 'c6', text: 'done' } },
      { type: 'message', text: 'done' },
    ],
    [
      {
        type: 'turn.completed',
        usage: { input_tokens: 8, cached_input_tokens: 1, output_tokens: 3, reasoning_output_tokens: 0 },
      },
      { type: 'usage', inputTokens: 8, outputTokens: 3, cachedTokens: 1 },
    ],
    [
      { type: 'turn.failed', error: { message: 'oops' } },
      { type: 'error', kind: 'unknown', message: 'oops', retryable: false },
    ],
    [
      { type: 'item.completed', item: { type: 'todo_list', id: 'c7', items: [] } },
      null,
    ],
    [
      { type: 'item.started', item: { type: 'agent_message', id: 'c8', text: 'partial' } },
      null,
    ],
  ] as const)('translates correctly', (input, expected) => {
    expect(translateThreadEvent(input)).toEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// Task 5: cancel() aborts active thread
// ---------------------------------------------------------------------------
describe('CodexAgentAdapter.cancel', () => {
  it('aborts the running thread after init is complete', async () => {
    const a = new CodexAgentAdapter({ apiKey: 'sk-test' }) // CI-allow-literal
    const iter = a.start({ intent: 'x', model: 'gpt-5', sandboxRoot: '/tmp' })[Symbol.asyncIterator]() // CI-allow-literal
    await iter.next() // agent_init_started
    await iter.next() // agent_init_ok (at this point _abort is set)
    await a.cancel()
    expect((a as any)._abort?.signal.aborted).toBe(true)
  })
})
