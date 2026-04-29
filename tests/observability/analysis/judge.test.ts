/**
 * Tests for judge.ts — verifies the Anthropic SDK request shape and verdict
 * extraction. The Anthropic client is mocked; no network calls are made.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// vi.hoisted ensures these fns are available inside the vi.mock factory,
// which is hoisted before all imports in vitest ESM mode.
const { mockCreate } = vi.hoisted(() => {
  return { mockCreate: vi.fn() }
})

vi.mock('@anthropic-ai/sdk', () => {
  class MockAnthropic {
    messages = { create: mockCreate }
  }
  return { default: MockAnthropic }
})

import { runJudge } from '../../../src/observability/analysis/judge'
import type { ChanakayaEvent, QualityMetrics } from '../../../src/observability/phoenix'

// ---------------------------------------------------------------------------

const MINIMAL_METRICS: QualityMetrics = {
  taskOutcome: 'complete',
  runStatus: 'success',
  toolCalls: 5,
  toolErrors: 0,
  toolErrorRate: 0,
  durationMs: 12000,
  summaryLength: 42,
}

const MINIMAL_EVENTS: ChanakayaEvent[] = [
  {
    type: 'run:created',
    runId: 'run-test',
    timestamp: new Date().toISOString(),
    payload: { intent: 'add pagination to GET /api/posts' },
  } as ChanakayaEvent,
  {
    type: 'task_complete',
    runId: 'run-test',
    timestamp: new Date().toISOString(),
    payload: { summary: 'Pagination added to the endpoint.' },
  } as ChanakayaEvent,
]

function makeToolUseResponse(input: { verdict: string; score: number; reasoning: string }) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-4-5-20251001',
    stop_reason: 'tool_use',
    content: [
      {
        type: 'tool_use',
        id: 'tu_test',
        name: 'verdict',
        input,
      },
    ],
    usage: { input_tokens: 100, output_tokens: 50 },
  }
}

beforeEach(() => {
  mockCreate.mockReset()
  process.env.ANTHROPIC_API_KEY = 'test-key'
  delete process.env.CHANAKYA_JUDGE_MODEL
})

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY
})

describe('runJudge — SDK request shape', () => {
  it('sends system as an array with cache_control on the text block', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 0.9, reasoning: 'looks good' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(Array.isArray(args.system)).toBe(true)
    expect(args.system[0].type).toBe('text')
    expect(args.system[0].cache_control).toEqual({ type: 'ephemeral' })
    expect(typeof args.system[0].text).toBe('string')
    expect(args.system[0].text.length).toBeGreaterThan(0)
  })

  it('does NOT include top-level cache_control or output_config', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 0.9, reasoning: 'ok' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(args).not.toHaveProperty('cache_control')
    expect(args).not.toHaveProperty('output_config')
  })

  it('includes a tools array with a verdict tool whose input_schema matches VERDICT_SCHEMA', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'partial', score: 0.5, reasoning: 'unclear' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(Array.isArray(args.tools)).toBe(true)
    const verdictTool = args.tools.find((t: { name: string }) => t.name === 'verdict')
    expect(verdictTool).toBeDefined()
    expect(verdictTool.input_schema).toMatchObject({
      type: 'object',
      properties: {
        verdict: { type: 'string', enum: ['pass', 'fail', 'partial'] },
        score: { type: 'number' },
        reasoning: { type: 'string' },
      },
      required: ['verdict', 'score', 'reasoning'],
    })
  })

  it('sets tool_choice to force the verdict tool', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'fail', score: 0.0, reasoning: 'failed' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(args.tool_choice).toEqual({ type: 'tool', name: 'verdict' })
  })

  it('uses the DEFAULT_MODEL when CHANAKYA_JUDGE_MODEL is not set', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 1.0, reasoning: 'great' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(args.model).toBe('claude-haiku-4-5-20251001')
  })

  it('uses CHANAKYA_JUDGE_MODEL env var when set', async () => {
    process.env.CHANAKYA_JUDGE_MODEL = 'claude-sonnet-4-6'
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 0.8, reasoning: 'good' }))

    await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    const args = mockCreate.mock.calls[0][0]
    expect(args.model).toBe('claude-sonnet-4-6')
  })
})

describe('runJudge — verdict extraction from tool_use block', () => {
  it('reads verdict from the tool_use content block input (not text)', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 0.95, reasoning: 'task completed' }))

    const result = await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    expect(result.verdict).toBe('pass')
    expect(result.score).toBeCloseTo(0.95)
    expect(result.reasoning).toBe('task completed')
    expect(result.model).toBe('claude-haiku-4-5-20251001')
  })

  it('finds tool_use block even when content has multiple blocks', async () => {
    mockCreate.mockResolvedValue({
      id: 'msg_multi',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-4-5-20251001',
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: 'Let me evaluate this.' },
        {
          type: 'tool_use',
          id: 'tu_multi',
          name: 'verdict',
          input: { verdict: 'partial', score: 0.5, reasoning: 'some done' },
        },
      ],
      usage: { input_tokens: 80, output_tokens: 30 },
    })

    const result = await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)

    expect(result.verdict).toBe('partial')
    expect(result.score).toBeCloseTo(0.5)
    expect(result.reasoning).toBe('some done')
  })

  it('clamps score to [0, 1]', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'pass', score: 1.5, reasoning: 'over' }))
    const r1 = await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)
    expect(r1.score).toBe(1)

    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'fail', score: -0.3, reasoning: 'under' }))
    const r2 = await runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)
    expect(r2.score).toBe(0)
  })

  it('throws when no tool_use block is in the response', async () => {
    mockCreate.mockResolvedValue({
      id: 'msg_noblock',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-4-5-20251001',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Here is my verdict: pass' }],
      usage: { input_tokens: 50, output_tokens: 20 },
    })

    await expect(runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)).rejects.toThrow(
      'Judge returned no tool_use content'
    )
  })

  it('throws when ANTHROPIC_API_KEY is missing', async () => {
    delete process.env.ANTHROPIC_API_KEY

    await expect(runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)).rejects.toThrow(
      'ANTHROPIC_API_KEY is not set'
    )
  })

  it('throws when verdict value is not pass/fail/partial', async () => {
    mockCreate.mockResolvedValue(makeToolUseResponse({ verdict: 'unknown', score: 0.5, reasoning: 'hmm' }))

    await expect(runJudge('run-test', MINIMAL_EVENTS, MINIMAL_METRICS)).rejects.toThrow(
      'Judge returned unexpected verdict: unknown'
    )
  })
})
