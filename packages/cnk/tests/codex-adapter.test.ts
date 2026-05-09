/**
 * Integration tests for CodexAgentAdapter — D10-D13.
 * Uses _loadCodex injection seam — no real @openai/codex-sdk, no network.
 * Mirrors antigravity-adapter.test.ts structure.
 *
 * Spec: 2026-05-09-cnk-codex-shape-parity-design.md §6
 */

import { describe, expect, it } from 'vitest'
import { CodexAgentAdapter } from '../src/adapters/codex.js'
import type { AgentEvent } from '../src/adapter.js'

// ---------------------------------------------------------------------------
// Fake SDK factory helpers
// ---------------------------------------------------------------------------

/**
 * Build a fake @openai/codex-sdk module whose Codex.startThread().runStreamed()
 * yields the provided ThreadEvents as an async generator then closes cleanly.
 */
function makeFakeSdk(
  threadEvents: unknown[],
  opts: { abortAfterNth?: number } = {},
) {
  return {
    Codex: class FakeCodex {
      constructor(_opts: Record<string, unknown>) {}
      startThread(_opts: Record<string, unknown>) {
        return {
          runStreamed: async (_input: string, runOpts: { signal: AbortSignal }) => {
            let count = 0
            return {
              events: (async function* () {
                for (const evt of threadEvents) {
                  if (opts.abortAfterNth !== undefined && count >= opts.abortAfterNth) {
                    // Pause until signal aborts (simulates mid-stream cancellation)
                    await new Promise<void>((resolve) => {
                      if (runOpts.signal.aborted) { resolve(); return }
                      runOpts.signal.addEventListener('abort', () => resolve(), { once: true })
                    })
                    return
                  }
                  yield evt
                  count++
                }
              })(),
            }
          },
        }
      }
    },
  }
}

/** Collect all AgentEvents from start() up through (and including) the terminal event. */
async function collectEvents(
  adapter: CodexAgentAdapter,
  intent = 'hello',
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of adapter.start({ intent, cwd: '/tmp' })) {
    events.push(e)
    if (e.type === 'done' || e.type === 'error') break
  }
  return events
}

// ---------------------------------------------------------------------------
// D10: end-to-end stream emits per-turn usage events followed by one
//      sessionLevel:true event BEFORE done.
// ---------------------------------------------------------------------------

describe('CodexAgentAdapter — D10: end-to-end normal stream', () => {
  it('emits per-turn usage(s) then one sessionLevel:true usage before done', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_d10' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'hello back' } },
      {
        type: 'turn.completed',
        usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 5, reasoning_output_tokens: 3 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const types = events.map(e => e.type)

    // Must have done at end
    expect(types[types.length - 1]).toBe('done')

    // Must have at least one per-turn usage
    const usageEvents = events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[]
    expect(usageEvents.length).toBeGreaterThanOrEqual(2) // per-turn + session-level

    // Per-turn usage event
    const perTurn = usageEvents.find(u => !u.sessionLevel)
    expect(perTurn).toBeDefined()
    expect(perTurn!.inputTokens).toBe(100)
    expect(perTurn!.reasoningOutputTokens).toBe(3)

    // Exactly one session-level usage event
    const sessionUsages = usageEvents.filter(u => u.sessionLevel === true)
    expect(sessionUsages.length).toBe(1)

    const su = sessionUsages[0]
    expect(su.sessionId).toBe('ses_d10')
    expect(su.inputTokens).toBe(100)
    expect(su.outputTokens).toBe(20)
    expect(su.cachedTokens).toBe(5)
    expect(su.reasoningOutputTokens).toBe(3)
    expect(su.numTurns).toBe(1)
    expect(su.serviceTier).toBe('codex')
    expect(su.costUsd).toBe(0)
    expect(typeof su.durationMs).toBe('number')
    expect(su.durationMs).toBeGreaterThanOrEqual(0)

    // Session-level usage must come before done
    const sessionUsageIdx = events.indexOf(sessionUsages[0])
    const doneIdx = events.findIndex(e => e.type === 'done')
    expect(sessionUsageIdx).toBeLessThan(doneIdx)
  })

  it('aggregates tokens across multiple turns (D10 multi-turn variant)', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_multi' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 100, output_tokens: 30, cached_input_tokens: 10, reasoning_output_tokens: 5 },
      },
      {
        type: 'turn.completed',
        usage: { input_tokens: 200, output_tokens: 40, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const sessionUsages = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .filter(u => u.sessionLevel === true)

    expect(sessionUsages.length).toBe(1)
    const su = sessionUsages[0]
    expect(su.inputTokens).toBe(300)      // 100+200
    expect(su.outputTokens).toBe(70)      // 30+40
    expect(su.cachedTokens).toBe(10)      // 10+0
    expect(su.reasoningOutputTokens).toBe(5) // 5+0
    expect(su.numTurns).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// D11: cancelled-mid-stream path emits session-level usage before cancelled-error
// ---------------------------------------------------------------------------

describe('CodexAgentAdapter — D11: cancelled mid-stream', () => {
  it('emits session-level usage before cancelled-error when abort fires mid-stream', async () => {
    const adapter = new CodexAgentAdapter()

    // Generator yields one turn.completed then blocks waiting for abort
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_d11' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 50, output_tokens: 10, cached_input_tokens: 0, reasoning_output_tokens: 2 },
      },
      // this event will never be yielded — generator will block on abort instead
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'answer' } },
    ], { abortAfterNth: 2 }) as any  // block after yielding thread.started + turn.completed

    const events: AgentEvent[] = []
    // Cancel after seeing the per-turn usage event
    for await (const e of adapter.start({ intent: 'test', cwd: '/tmp' })) {
      events.push(e)
      if (e.type === 'usage' && !(e as Extract<AgentEvent, { type: 'usage' }>).sessionLevel) {
        // Abort now — this triggers mid-stream cancellation path
        await adapter.cancel()
      }
      if (e.type === 'done' || e.type === 'error') break
    }

    const types = events.map(e => e.type)
    const usageEvents = events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[]
    const sessionUsage = usageEvents.find(u => u.sessionLevel === true)
    const errorIdx = types.indexOf('error')
    const sessionUsageIdx = sessionUsage ? events.indexOf(sessionUsage) : -1

    expect(sessionUsage).toBeDefined()
    expect(sessionUsage!.sessionId).toBe('ses_d11')
    expect(sessionUsageIdx).toBeGreaterThanOrEqual(0)
    expect(errorIdx).toBeGreaterThanOrEqual(0)
    // session-level usage must precede cancelled-error
    expect(sessionUsageIdx).toBeLessThan(errorIdx)

    const errEvent = events[errorIdx] as Extract<AgentEvent, { type: 'error' }>
    expect(errEvent.message).toBe('cancelled')
  })
})

// ---------------------------------------------------------------------------
// D12: turn.failed path emits session-level usage before error
// ---------------------------------------------------------------------------

describe('CodexAgentAdapter — D12: turn.failed path', () => {
  it('emits session-level usage before error when turn.failed arrives', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_d12' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 80, output_tokens: 15, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
      { type: 'turn.failed', error: { message: 'model context window exceeded' } },
    ]) as any

    const events = await collectEvents(adapter)
    const types = events.map(e => e.type)

    // Must end with error
    expect(types[types.length - 1]).toBe('error')

    const usageEvents = events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[]
    const sessionUsage = usageEvents.find(u => u.sessionLevel === true)
    expect(sessionUsage).toBeDefined()
    expect(sessionUsage!.sessionId).toBe('ses_d12')
    expect(sessionUsage!.numTurns).toBe(1)

    const sessionUsageIdx = events.indexOf(sessionUsage!)
    const errorIdx = types.indexOf('error')
    expect(sessionUsageIdx).toBeLessThan(errorIdx)
  })
})

// ---------------------------------------------------------------------------
// D13: idempotency — only ONE session-level usage event regardless of path
// ---------------------------------------------------------------------------

describe('CodexAgentAdapter — D13: idempotency guard', () => {
  it('emits exactly one sessionLevel:true usage event on normal end-to-end run', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_d13' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 40, output_tokens: 8, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const sessionLevelUsages = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .filter(u => u.sessionLevel === true)

    expect(sessionLevelUsages.length).toBe(1)
  })

  it('emits exactly one sessionLevel:true usage event on turn.failed error path', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_d13b' },
      {
        type: 'turn.completed',
        usage: { input_tokens: 20, output_tokens: 5, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
      { type: 'turn.failed', error: { message: 'network error' } },
    ]) as any

    const events = await collectEvents(adapter)
    const sessionLevelUsages = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .filter(u => u.sessionLevel === true)

    expect(sessionLevelUsages.length).toBe(1)
  })

  it('suppresses session-level usage when thread.started never arrived', async () => {
    const adapter = new CodexAgentAdapter()
    // No thread.started event — generator jumps straight to turn.completed then done
    adapter._loadCodex = async () => makeFakeSdk([
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const sessionLevelUsages = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .filter(u => u.sessionLevel === true)

    // Per spec §7: suppress session-level usage if thread.started never arrived
    expect(sessionLevelUsages.length).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Summary capture: synthesized `done` must carry the last agent_message text,
// not an empty string. Without this, terminal envelope `data.summary` is '' and
// orchestrator callers using `cnk run --format summary` get no answer.
// ---------------------------------------------------------------------------

describe('CodexAgentAdapter — summary capture from agent_message', () => {
  it('synthesized done.summary equals the last agent_message text', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_sum' },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'first message' } },
      { type: 'item.completed', item: { id: 'm2', type: 'agent_message', text: 'final answer' } },
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const done = events.find(e => e.type === 'done') as Extract<AgentEvent, { type: 'done' }> | undefined
    expect(done).toBeDefined()
    expect(done!.summary).toBe('final answer')
  })

  it('session usage event echoes args.model when caller passed --model', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_model_passed' },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'ok' } },
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events: AgentEvent[] = []
    for await (const e of adapter.start({ intent: 'hi', cwd: '/tmp', model: 'gpt-5' })) {
      events.push(e)
      if (e.type === 'done' || e.type === 'error') break
    }

    const sessionUsage = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .find(u => u.sessionLevel === true)
    expect(sessionUsage).toBeDefined()
    expect(sessionUsage!.model).toBe('gpt-5')
  })

  it('session usage event falls back to default model string when args.model unset (non-null)', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_model_default' },
      { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'ok' } },
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 0, reasoning_output_tokens: 0 },
      },
    ]) as any

    const events: AgentEvent[] = []
    for await (const e of adapter.start({ intent: 'hi', cwd: '/tmp' })) {
      events.push(e)
      if (e.type === 'done' || e.type === 'error') break
    }

    const sessionUsage = (events.filter(e => e.type === 'usage') as Extract<AgentEvent, { type: 'usage' }>[])
      .find(u => u.sessionLevel === true)
    expect(sessionUsage).toBeDefined()
    // Codex SDK does not expose effective model (see docs/notes — SessionConfiguredEvent
    // strips it at JSONL boundary). Adapter echoes args.model || first DEFAULT_MODELS
    // so the field is never null.
    expect(sessionUsage!.model).toBeTruthy()
    expect(typeof sessionUsage!.model).toBe('string')
  })

  it('synthesized done.summary is empty when no agent_message arrived', async () => {
    const adapter = new CodexAgentAdapter()
    adapter._loadCodex = async () => makeFakeSdk([
      { type: 'thread.started', thread_id: 'ses_sum_empty' },
      { type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'thinking only' } },
      {
        type: 'turn.completed',
        usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, reasoning_output_tokens: 5 },
      },
    ]) as any

    const events = await collectEvents(adapter)
    const done = events.find(e => e.type === 'done') as Extract<AgentEvent, { type: 'done' }> | undefined
    expect(done).toBeDefined()
    expect(done!.summary).toBe('')
  })
})
