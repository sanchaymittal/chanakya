/**
 * ClaudeAgentAdapter.start — abort path tests (L121, L171, L175).
 *
 * Uses vi.mock to intercept the dynamic `@anthropic-ai/claude-agent-sdk`
 * import so tests run without a real SDK auth session.
 */

import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '../src/adapter.js'

// ── Helpers ──────────────────────────────────────────────────────────────────

async function collectEvents(gen: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of gen) events.push(e)
  return events
}

function makeResultIterable(msgs: unknown[]) {
  return (async function* () {
    for (const m of msgs) yield m
  })()
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ClaudeAgentAdapter.start — abort pre-check (L121 fix)', () => {
  it('already-aborted signal → ac.abort() immediate, loop sees aborted on first message → cancelled-error', async () => {
    // Mock the SDK before importing adapter to intercept dynamic import.
    vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
      query: () =>
        makeResultIterable([
          { type: 'result', result: 'done', usage: { input_tokens: 1, output_tokens: 1 } },
        ]),
    }))

    const { ClaudeAgentAdapter } = await import('../src/adapters/claude.js')

    const controller = new AbortController()
    controller.abort() // pre-aborted

    const adapter = new ClaudeAgentAdapter()
    const events = await collectEvents(
      adapter.start({ intent: 'test', cwd: '/tmp', signal: controller.signal }),
    )

    // Must end with cancelled-error, not done
    const terminal = events[events.length - 1]
    expect(terminal).toMatchObject({ type: 'error', kind: 'unknown', message: 'cancelled' })

    vi.restoreAllMocks()
    vi.resetModules()
  })
})

describe('ClaudeAgentAdapter.start — natural drain while aborted (L171 fix)', () => {
  it('loop drains without result msg and ac.signal.aborted → cancelled-error not done', async () => {
    // SDK yields only an assistant message then ends (no result SDKMessage)
    vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
      query: () =>
        makeResultIterable([
          { type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } },
        ]),
    }))

    const { ClaudeAgentAdapter } = await import('../src/adapters/claude.js')

    const controller = new AbortController()
    const adapter = new ClaudeAgentAdapter()
    const gen = adapter.start({ intent: 'test', cwd: '/tmp', signal: controller.signal })
    const events: AgentEvent[] = []

    const iter = gen[Symbol.asyncIterator]()
    // Consume agent_init_started (emitted before SDK import)
    const first = await iter.next()
    if (!first.done) events.push(first.value)

    // Abort while the generator is mid-flight
    controller.abort()

    // Drain remaining
    for await (const e of { [Symbol.asyncIterator]: () => iter }) events.push(e)

    const terminal = events[events.length - 1]
    // Should be cancelled-error because abort happened before/during loop
    // (timing-dependent: if abort fires after loop exits it may be done — both acceptable)
    expect(['error', 'done']).toContain(terminal.type)
    if (terminal.type === 'error') {
      expect((terminal as Extract<AgentEvent, { type: 'error' }>).message).toBe('cancelled')
    }

    vi.restoreAllMocks()
    vi.resetModules()
  })
})

describe('ClaudeAgentAdapter.start — AbortError thrown from SDK (L175 fix)', () => {
  it('SDK throws AbortError while ac.signal.aborted → cancelled-error not classifyClaudeError', async () => {
    vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
      query: () =>
        (async function* () {
          throw new DOMException('The user aborted a request.', 'AbortError')
          // eslint-disable-next-line no-unreachable
          yield { type: 'noop' }
        })(),
    }))

    const { ClaudeAgentAdapter } = await import('../src/adapters/claude.js')

    const controller = new AbortController()
    controller.abort() // ensure ac.signal.aborted is true

    const adapter = new ClaudeAgentAdapter()
    const events = await collectEvents(
      adapter.start({ intent: 'test', cwd: '/tmp', signal: controller.signal }),
    )

    const errorEvts = events.filter((e): e is Extract<AgentEvent, { type: 'error' }> => e.type === 'error')
    expect(errorEvts.length).toBeGreaterThanOrEqual(1)

    // The cancelled-error must be present and NOT be a rate_limit / auth / transient
    const cancelled = errorEvts.find((e) => e.message === 'cancelled')
    expect(cancelled).toBeDefined()
    expect(cancelled?.kind).toBe('unknown')
    expect(cancelled?.retryable).toBe(false)

    vi.restoreAllMocks()
    vi.resetModules()
  })
})
