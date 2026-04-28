/**
 * Unit tests for eventToSpan — pure event → span mapping.
 *
 * No Node built-in mocking needed (no fs/network calls in eventToSpan.ts).
 */

import { describe, it, expect } from 'vitest'
import { buildRunSpan, computeQualityMetrics } from '../../../src/observability/phoenix/eventToSpan'
import type { ChanakayaEvent, TokenCounts } from '../../../src/observability/phoenix/eventToSpan'
import fs from 'fs'
import path from 'path'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function loadFixture(name: string): ChanakayaEvent[] {
  const file = path.join(__dirname, '../../fixtures/events', name)
  const contents = fs.readFileSync(file, 'utf8')
  return contents
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as ChanakayaEvent)
}

// ---------------------------------------------------------------------------
// Complete run with tool calls
// ---------------------------------------------------------------------------

describe('buildRunSpan — complete run', () => {
  const events = loadFixture('complete-run.jsonl')
  const tokens: TokenCounts = { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 }
  const span = buildRunSpan('test-run-001', events, tokens, 'gemini-2.5-flash')

  it('produces a root AGENT span', () => {
    expect(span.attributes['openinference.span.kind']).toBe('AGENT')
  })

  it('sets session.id to runId', () => {
    expect(span.attributes['session.id']).toBe('test-run-001')
  })

  it('extracts intent from run:created into input.value', () => {
    expect(span.attributes['input.value']).toBe('List 3 files in the current directory')
  })

  it('extracts task summary into output.value', () => {
    expect(span.attributes['output.value']).toBe('file1.txt, file2.ts, file3.md')
  })

  it('attaches token count attributes', () => {
    expect(span.attributes['llm.token_count.prompt']).toBe(1000)
    expect(span.attributes['llm.token_count.completion']).toBe(200)
    expect(span.attributes['llm.token_count.total']).toBe(1200)
  })

  it('attaches model name', () => {
    expect(span.attributes['llm.model_name']).toBe('gemini-2.5-flash')
  })

  it('has a traceId and spanId', () => {
    expect(span.traceId).toBeTruthy()
    expect(span.spanId).toBeTruthy()
  })

  it('has a startTime and endTime', () => {
    expect(span.startTime).toBeTruthy()
    expect(span.endTime).toBeTruthy()
    // endTime must be >= startTime
    expect(new Date(span.endTime!).getTime()).toBeGreaterThanOrEqual(new Date(span.startTime).getTime())
  })

  it('emits state:* events as span events (not child spans)', () => {
    const stateEvents = span.events.filter(e => e.name.startsWith('state:'))
    expect(stateEvents.length).toBeGreaterThan(0)
  })

  it('has a CHAIN child span per taskId', () => {
    const chainSpans = span.children.filter(c => c.attributes['openinference.span.kind'] === 'CHAIN')
    expect(chainSpans.length).toBe(1)
  })

  describe('CHAIN child span', () => {
    const chain = span.children.find(c => c.attributes['openinference.span.kind'] === 'CHAIN')!

    it('has parentSpanId pointing to root', () => {
      expect(chain.parentSpanId).toBe(span.spanId)
    })

    it('sets user.id to agent name', () => {
      expect(chain.attributes['user.id']).toBe('gemini')
    })

    it('has TOOL grandchildren', () => {
      const toolSpans = chain.children.filter(c => c.attributes['openinference.span.kind'] === 'TOOL')
      expect(toolSpans.length).toBeGreaterThan(0)
    })

    describe('TOOL grandchild for read_file', () => {
      const tool = chain.children.find(c => c.attributes['tool.name'] === 'read_file')!

      it('exists', () => {
        expect(tool).toBeDefined()
      })

      it('has TOOL span kind', () => {
        expect(tool.attributes['openinference.span.kind']).toBe('TOOL')
      })

      it('has input.value from tool_call input', () => {
        expect(tool.attributes['input.value']).toContain('"path"')
      })

      it('has output.value from tool_result output', () => {
        expect(tool.attributes['output.value']).toContain('file1.txt')
      })

      it('has parentSpanId pointing to CHAIN span', () => {
        expect(tool.parentSpanId).toBe(chain.spanId)
      })
    })
  })
})

// ---------------------------------------------------------------------------
// Run with no token counts
// ---------------------------------------------------------------------------

describe('buildRunSpan — no usage (missing token counts)', () => {
  const events = loadFixture('no-usage-run.jsonl')
  const span = buildRunSpan('test-run-002', events)

  it('produces a valid AGENT span without token attributes', () => {
    expect(span.attributes['openinference.span.kind']).toBe('AGENT')
    expect(span.attributes['llm.token_count.prompt']).toBeUndefined()
    expect(span.attributes['llm.token_count.completion']).toBeUndefined()
    expect(span.attributes['llm.token_count.total']).toBeUndefined()
  })

  it('has no model_name when not provided', () => {
    expect(span.attributes['llm.model_name']).toBeUndefined()
  })

  it('still has startTime and spanId', () => {
    expect(span.startTime).toBeTruthy()
    expect(span.spanId).toBeTruthy()
  })

  it('child CHAIN span output is task summary', () => {
    const chain = span.children[0]
    expect(chain?.attributes['output.value']).toBe('done')
  })
})

// ---------------------------------------------------------------------------
// Failed run
// ---------------------------------------------------------------------------

describe('buildRunSpan — failed task', () => {
  const events = loadFixture('failed-run.jsonl')
  const span = buildRunSpan('test-run-003', events)

  it('has CHAIN child with failure reason in output.value', () => {
    const chain = span.children.find(c => c.attributes['openinference.span.kind'] === 'CHAIN')
    expect(chain).toBeDefined()
    expect(chain!.attributes['output.value']).toBe('command not found')
  })

  it('has a TOOL span for the failed tool call', () => {
    const chain = span.children.find(c => c.attributes['openinference.span.kind'] === 'CHAIN')!
    const toolSpan = chain.children.find(c => c.attributes['tool.name'] === 'run_command')
    expect(toolSpan).toBeDefined()
    expect(toolSpan!.attributes['output.value']).toContain('error:')
  })
})

// ---------------------------------------------------------------------------
// Parent-child span relationship integrity
// ---------------------------------------------------------------------------

describe('span relationship integrity', () => {
  const events = loadFixture('complete-run.jsonl')
  const span = buildRunSpan('test-run-001', events)

  it('root span has no parentSpanId', () => {
    expect(span.parentSpanId).toBeUndefined()
  })

  it('all child spans share the same traceId as root', () => {
    for (const child of span.children) {
      expect(child.traceId).toBe(span.traceId)
      for (const grandchild of child.children) {
        expect(grandchild.traceId).toBe(span.traceId)
      }
    }
  })

  it('span IDs are unique across all spans in the tree', () => {
    const ids = new Set<string>()
    ids.add(span.spanId)
    for (const child of span.children) {
      ids.add(child.spanId)
      for (const gc of child.children) {
        ids.add(gc.spanId)
      }
    }
    const total = 1 + span.children.length + span.children.reduce((s, c) => s + c.children.length, 0)
    expect(ids.size).toBe(total)
  })
})

// ---------------------------------------------------------------------------
// Empty / minimal events list
// ---------------------------------------------------------------------------

describe('buildRunSpan — empty events list', () => {
  it('does not throw and returns a valid span', () => {
    const span = buildRunSpan('empty-run', [])
    expect(span.spanId).toBeTruthy()
    expect(span.attributes['openinference.span.kind']).toBe('AGENT')
    expect(span.children).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Quality metrics
// ---------------------------------------------------------------------------

describe('computeQualityMetrics', () => {
  it('complete-run.jsonl: success, 2 tool calls, no errors, complete outcome', () => {
    const events = loadFixture('complete-run.jsonl')
    const m = computeQualityMetrics(events)
    expect(m.runStatus).toBe('success')
    expect(m.taskOutcome).toBe('complete')
    expect(m.toolCalls).toBe(2)
    expect(m.toolErrors).toBe(0)
    expect(m.toolErrorRate).toBe(0)
    expect(m.durationMs).toBeGreaterThan(0)
    expect(m.summaryLength).toBe('file1.txt, file2.ts, file3.md'.length)
  })

  it('failed-run.jsonl: failed outcome and 100% tool error rate', () => {
    const events = loadFixture('failed-run.jsonl')
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('failed')
    expect(m.toolCalls).toBe(1)
    expect(m.toolErrors).toBe(1)
    expect(m.toolErrorRate).toBe(1)
    // No run_complete in this fixture — runStatus should be empty.
    expect(m.runStatus).toBe('')
    expect(m.summaryLength).toBe(0)
  })

  it('no-usage-run.jsonl: minimal events still produce defaults without throwing', () => {
    const events = loadFixture('no-usage-run.jsonl')
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('complete')
    expect(m.runStatus).toBe('success')
    expect(m.toolCalls).toBe(0)
    expect(m.toolErrors).toBe(0)
    expect(m.toolErrorRate).toBe(0)
    expect(m.summaryLength).toBe('done'.length)
  })

  it('empty event list: zero defaults, no_terminal outcome', () => {
    const m = computeQualityMetrics([])
    expect(m.taskOutcome).toBe('no_terminal')
    expect(m.runStatus).toBe('')
    expect(m.durationMs).toBe(0)
    expect(m.toolCalls).toBe(0)
    expect(m.toolErrors).toBe(0)
    expect(m.toolErrorRate).toBe(0)
    expect(m.summaryLength).toBe(0)
  })

  it("state:completed without task_complete → taskOutcome 'complete', summaryLength 0", () => {
    const events: ChanakayaEvent[] = [
      { runId: 'r1', type: 'run:created', payload: { intent: 'test' }, ts: '2024-01-01T00:00:00.000Z' },
      { runId: 'r1', type: 'agent_started', payload: { agent: 'gemini' }, ts: '2024-01-01T00:00:01.000Z' },
      { runId: 'r1', type: 'state:completed', payload: {}, ts: '2024-01-01T00:00:05.000Z' },
    ]
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('complete')
    expect(m.summaryLength).toBe(0)
  })

  it("state:merged without task_complete → taskOutcome 'complete'", () => {
    const events: ChanakayaEvent[] = [
      { runId: 'r2', type: 'run:created', payload: { intent: 'test' }, ts: '2024-01-01T00:00:00.000Z' },
      { runId: 'r2', type: 'agent_started', payload: { agent: 'gemini' }, ts: '2024-01-01T00:00:01.000Z' },
      { runId: 'r2', type: 'state:merged', payload: {}, ts: '2024-01-01T00:00:05.000Z' },
    ]
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('complete')
  })

  it("state:failed without task_failed → taskOutcome 'failed'", () => {
    const events: ChanakayaEvent[] = [
      { runId: 'r3', type: 'run:created', payload: { intent: 'test' }, ts: '2024-01-01T00:00:00.000Z' },
      { runId: 'r3', type: 'agent_started', payload: { agent: 'gemini' }, ts: '2024-01-01T00:00:01.000Z' },
      { runId: 'r3', type: 'state:failed', payload: {}, ts: '2024-01-01T00:00:05.000Z' },
    ]
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('failed')
  })

  it("task_complete + state:failed both present → taskOutcome 'complete' (task_* wins)", () => {
    const events: ChanakayaEvent[] = [
      { runId: 'r4', type: 'run:created', payload: { intent: 'test' }, ts: '2024-01-01T00:00:00.000Z' },
      { runId: 'r4', taskId: 't1', type: 'agent_started', payload: { agent: 'gemini' }, ts: '2024-01-01T00:00:01.000Z' },
      { runId: 'r4', taskId: 't1', type: 'task_complete', payload: { summary: 'done' }, ts: '2024-01-01T00:00:04.000Z' },
      { runId: 'r4', type: 'state:failed', payload: {}, ts: '2024-01-01T00:00:05.000Z' },
    ]
    const m = computeQualityMetrics(events)
    expect(m.taskOutcome).toBe('complete')
  })
})

describe('buildRunSpan — quality attributes on root span', () => {
  it('attaches chanakya.* attributes from computeQualityMetrics', () => {
    const events = loadFixture('complete-run.jsonl')
    const span = buildRunSpan('test-run-001', events)
    expect(span.attributes['chanakya.run.status']).toBe('success')
    expect(span.attributes['chanakya.task.outcome']).toBe('complete')
    expect(span.attributes['chanakya.tool.calls']).toBe(2)
    expect(span.attributes['chanakya.tool.errors']).toBe(0)
    expect(span.attributes['chanakya.tool.error_rate']).toBe(0)
    expect(span.attributes['chanakya.run.duration_ms']).toBeGreaterThan(0)
  })
})
