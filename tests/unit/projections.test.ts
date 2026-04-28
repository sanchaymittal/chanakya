/**
 * Tests for the projections layer: threadTree, spanTree, tokenRollup, stateTimeline.
 *
 * All tests use synthetic ProjectionEvent fixtures — no SQLite, no filesystem.
 * The round-trip test feeds EventRow-shaped data through toProjectionEvents() to
 * verify the full caller path.
 */

import { describe, it, expect } from 'vitest'
import type { ProjectionEvent } from '../../src/runtime/projections/types'
import { toProjectionEvents } from '../../src/runtime/projections/types'
import { threadTree } from '../../src/runtime/projections/thread-tree'
import { spanTree } from '../../src/runtime/projections/span-tree'
import { tokenRollup } from '../../src/runtime/projections/token-rollup'
import { stateTimeline } from '../../src/runtime/projections/state-timeline'
import type { EventRow } from '../../src/memory/sqlite'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let _idCounter = 1
function mkEvent(
  type: string,
  payload: unknown,
  opts: { threadId?: string | null; runId?: string; ts?: string } = {},
): ProjectionEvent {
  return {
    id: _idCounter++,
    runId: opts.runId ?? 'run-1',
    threadId: opts.threadId ?? null,
    type,
    payload,
    ts: opts.ts ?? new Date().toISOString(),
  }
}

function mkEventRow(
  type: string,
  payload: unknown,
  opts: { threadId?: string | null; runId?: string } = {},
): EventRow {
  return {
    id: _idCounter++,
    run_id: opts.runId ?? 'run-1',
    thread_id: opts.threadId ?? null,
    type,
    payload: JSON.stringify(payload),
    ts: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// toProjectionEvents (round-trip from EventRow)
// ---------------------------------------------------------------------------

describe('toProjectionEvents', () => {
  it('parses JSON payload and maps field names', () => {
    const rows: EventRow[] = [
      mkEventRow('task:registered', { taskId: 't1', name: 'root' }, { threadId: 't1', runId: 'run-x' }),
    ]
    const events = toProjectionEvents(rows)
    expect(events).toHaveLength(1)
    expect(events[0].type).toBe('task:registered')
    expect(events[0].runId).toBe('run-x')
    expect(events[0].threadId).toBe('t1')
    expect((events[0].payload as Record<string, unknown>).taskId).toBe('t1')
  })

  it('handles bad JSON payload gracefully (keeps raw string)', () => {
    const rows: EventRow[] = [{
      id: 999,
      run_id: 'run-bad',
      thread_id: null,
      type: 'whatever',
      payload: '{not valid json',
      ts: new Date().toISOString(),
    }]
    const events = toProjectionEvents(rows)
    expect(events[0].payload).toBe('{not valid json')
  })

  it('empty input returns empty output', () => {
    expect(toProjectionEvents([])).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// threadTree
// ---------------------------------------------------------------------------

describe('threadTree', () => {
  it('empty events → empty tree', () => {
    const result = threadTree([])
    expect(result.roots).toHaveLength(0)
    expect(result.byThreadId.size).toBe(0)
  })

  it('single task:registered creates one root node', () => {
    const events = [
      mkEvent('task:registered', { taskId: 't1', name: 'root' }, { threadId: 't1' }),
    ]
    const result = threadTree(events)
    expect(result.roots).toHaveLength(1)
    expect(result.roots[0].threadId).toBe('t1')
    expect(result.roots[0].name).toBe('root')
    expect(result.roots[0].taskIds).toContain('t1')
    expect(result.roots[0].children).toHaveLength(0)
  })

  it('parent/child wiring via parentThreadId in payload', () => {
    const events = [
      mkEvent('task:registered', { taskId: 't1', name: 'parent' }, { threadId: 't1' }),
      mkEvent('task:registered', { taskId: 't2', name: 'child', parentThreadId: 't1' }, { threadId: 't2' }),
    ]
    const result = threadTree(events)
    expect(result.roots).toHaveLength(1)
    expect(result.roots[0].threadId).toBe('t1')
    expect(result.roots[0].children).toHaveLength(1)
    expect(result.roots[0].children[0].threadId).toBe('t2')
    expect(result.byThreadId.get('t2')?.parentThreadId).toBe('t1')
  })

  it('multiple independent threads → multiple roots', () => {
    const events = [
      mkEvent('task:registered', { taskId: 'a', name: 'A' }, { threadId: 'a' }),
      mkEvent('task:registered', { taskId: 'b', name: 'B' }, { threadId: 'b' }),
    ]
    const result = threadTree(events)
    expect(result.roots).toHaveLength(2)
  })

  it('non-task:registered events are ignored', () => {
    const events = [
      mkEvent('task:running', { taskId: 't1' }, { threadId: 't1' }),
      mkEvent('tool_call', { tool: 'read' }, { threadId: 't1' }),
    ]
    const result = threadTree(events)
    expect(result.roots).toHaveLength(0)
  })

  it('deep nested threads (3 levels)', () => {
    const events = [
      mkEvent('task:registered', { taskId: 't1', name: 'root' }, { threadId: 't1' }),
      mkEvent('task:registered', { taskId: 't2', name: 'child', parentThreadId: 't1' }, { threadId: 't2' }),
      mkEvent('task:registered', { taskId: 't3', name: 'grandchild', parentThreadId: 't2' }, { threadId: 't3' }),
    ]
    const result = threadTree(events)
    expect(result.roots).toHaveLength(1)
    const root = result.roots[0]
    expect(root.children[0].children[0].threadId).toBe('t3')
  })
})

// ---------------------------------------------------------------------------
// spanTree
// ---------------------------------------------------------------------------

describe('spanTree', () => {
  it('empty events → empty tree', () => {
    const result = spanTree([])
    expect(result.roots).toHaveLength(0)
    expect(result.byTaskId.size).toBe(0)
  })

  it('task lifecycle: registered → ready → running → completed', () => {
    const ts1 = '2026-01-01T10:00:00.000Z'
    const ts2 = '2026-01-01T10:01:00.000Z'
    const events = [
      mkEvent('task:registered', { taskId: 't1', name: 'work' }, { threadId: 't1', ts: ts1 }),
      mkEvent('task:ready', { taskId: 't1' }, { threadId: 't1', ts: ts1 }),
      mkEvent('task:running', { taskId: 't1' }, { threadId: 't1', ts: ts1 }),
      mkEvent('task:complete', { taskId: 't1' }, { threadId: 't1', ts: ts2 }),
    ]
    const result = spanTree(events)
    const node = result.byTaskId.get('t1')!
    expect(node).toBeDefined()
    expect(node.state).toBe('completed')
    expect(node.startedAt).toBe(ts1)
    expect(node.completedAt).toBe(ts2)
    expect(node.name).toBe('work')
  })

  it('task failure sets state=failed + completedAt', () => {
    const ts = '2026-01-01T10:05:00.000Z'
    const events = [
      mkEvent('task:registered', { taskId: 'tf', name: 'fail-task' }, { threadId: 'tf' }),
      mkEvent('task:running', { taskId: 'tf' }, { threadId: 'tf', ts: '2026-01-01T10:04:00.000Z' }),
      mkEvent('task:failed', { taskId: 'tf', reason: 'timeout' }, { threadId: 'tf', ts: ts }),
    ]
    const result = spanTree(events)
    const node = result.byTaskId.get('tf')!
    expect(node.state).toBe('failed')
    expect(node.completedAt).toBe(ts)
  })

  it('parent/child via parentTaskId payload', () => {
    const events = [
      mkEvent('task:registered', { taskId: 'p', name: 'parent' }, { threadId: 'p' }),
      mkEvent('task:registered', { taskId: 'c', name: 'child', parentTaskId: 'p' }, { threadId: 'c' }),
    ]
    const result = spanTree(events)
    expect(result.roots).toHaveLength(1)
    expect(result.roots[0].taskId).toBe('p')
    expect(result.roots[0].children[0].taskId).toBe('c')
  })

  it('multiple root tasks', () => {
    const events = [
      mkEvent('task:registered', { taskId: 'x' }, { threadId: 'x' }),
      mkEvent('task:registered', { taskId: 'y' }, { threadId: 'y' }),
    ]
    const result = spanTree(events)
    expect(result.roots).toHaveLength(2)
  })

  it('unknown events are silently ignored', () => {
    const events = [
      mkEvent('tool_call', { tool: 'read' }),
      mkEvent('agent_started', { agent: 'gemini' }),
    ]
    const result = spanTree(events)
    expect(result.roots).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// tokenRollup
// ---------------------------------------------------------------------------

describe('tokenRollup', () => {
  it('empty events → zero totals', () => {
    const result = tokenRollup([])
    expect(result.total).toEqual({ input: 0, output: 0, cached: 0 })
    expect(Object.keys(result.byAgent)).toHaveLength(0)
    expect(Object.keys(result.byTask)).toHaveLength(0)
  })

  it('single token_usage event', () => {
    const events = [
      mkEvent('token_usage', { agent: 'gemini', taskId: 't1', input: 100, output: 50, cached: 10 }),
    ]
    const result = tokenRollup(events)
    expect(result.total).toEqual({ input: 100, output: 50, cached: 10 })
    expect(result.byAgent['gemini']).toEqual({ input: 100, output: 50, cached: 10 })
    expect(result.byTask['t1']).toEqual({ input: 100, output: 50, cached: 10 })
  })

  it('accumulates across multiple agents', () => {
    const events = [
      mkEvent('token_usage', { agent: 'gemini', taskId: 't1', input: 100, output: 50, cached: 0 }),
      mkEvent('token_usage', { agent: 'claude', taskId: 't2', input: 200, output: 80, cached: 30 }),
      mkEvent('token_usage', { agent: 'gemini', taskId: 't3', input: 50, output: 20, cached: 5 }),
    ]
    const result = tokenRollup(events)
    expect(result.byAgent['gemini']).toEqual({ input: 150, output: 70, cached: 5 })
    expect(result.byAgent['claude']).toEqual({ input: 200, output: 80, cached: 30 })
    expect(result.total).toEqual({ input: 350, output: 150, cached: 35 })
  })

  it('non-token_usage events are ignored', () => {
    const events = [
      mkEvent('task:complete', { taskId: 't1' }),
      mkEvent('tool_call', { tool: 'read' }),
      mkEvent('token_usage', { agent: 'claude', input: 10, output: 5, cached: 0 }),
    ]
    const result = tokenRollup(events)
    expect(result.total).toEqual({ input: 10, output: 5, cached: 0 })
  })

  it('missing cached field defaults to 0', () => {
    const events = [
      mkEvent('token_usage', { agent: 'claude', input: 100, output: 40 }),
    ]
    const result = tokenRollup(events)
    expect(result.total.cached).toBe(0)
  })

  it('unknown agent falls back to "unknown"', () => {
    const events = [
      mkEvent('token_usage', { input: 10, output: 5, cached: 0 }),
    ]
    const result = tokenRollup(events)
    expect(result.byAgent['unknown']).toBeDefined()
  })

  it('multiple tasks accumulate independently', () => {
    const events = [
      mkEvent('token_usage', { agent: 'a', taskId: 'task-1', input: 10, output: 5, cached: 0 }),
      mkEvent('token_usage', { agent: 'a', taskId: 'task-1', input: 20, output: 10, cached: 0 }),
      mkEvent('token_usage', { agent: 'a', taskId: 'task-2', input: 5, output: 2, cached: 0 }),
    ]
    const result = tokenRollup(events)
    expect(result.byTask['task-1']).toEqual({ input: 30, output: 15, cached: 0 })
    expect(result.byTask['task-2']).toEqual({ input: 5, output: 2, cached: 0 })
  })
})

// ---------------------------------------------------------------------------
// stateTimeline
// ---------------------------------------------------------------------------

describe('stateTimeline', () => {
  it('empty events → empty timeline', () => {
    expect(stateTimeline([])).toHaveLength(0)
  })

  it('run-level state transitions are captured', () => {
    const events = [
      mkEvent('state:queued', { state: 'queued' }, { ts: '2026-01-01T10:00:00.000Z' }),
      mkEvent('state:executing', { state: 'executing' }, { ts: '2026-01-01T10:01:00.000Z' }),
      mkEvent('state:completed', { state: 'completed' }, { ts: '2026-01-01T10:05:00.000Z' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline).toHaveLength(3)
    expect(timeline[0]).toMatchObject({ state: 'queued', subjectType: 'run' })
    expect(timeline[1]).toMatchObject({ state: 'executing', subjectType: 'run' })
    expect(timeline[2]).toMatchObject({ state: 'completed', subjectType: 'run' })
  })

  it('task-level transitions from bus events', () => {
    const events = [
      mkEvent('task:registered', { taskId: 't1' }, { threadId: 't1' }),
      mkEvent('task:running', { taskId: 't1' }, { threadId: 't1' }),
      mkEvent('task:complete', { taskId: 't1' }, { threadId: 't1' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline).toHaveLength(3)
    expect(timeline.map(e => e.state)).toEqual(['registered', 'running', 'completed'])
    expect(timeline.every(e => e.subjectType === 'task')).toBe(true)
    expect(timeline.every(e => e.subjectId === 't1')).toBe(true)
  })

  it('mixed run and task events in temporal order', () => {
    const events = [
      mkEvent('state:executing', { state: 'executing' }, { ts: '2026-01-01T10:00:00.000Z', runId: 'run-1' }),
      mkEvent('task:registered', { taskId: 't1' }, { threadId: 't1', ts: '2026-01-01T10:00:01.000Z' }),
      mkEvent('task:running', { taskId: 't1' }, { threadId: 't1', ts: '2026-01-01T10:00:02.000Z' }),
      mkEvent('task:complete', { taskId: 't1' }, { threadId: 't1', ts: '2026-01-01T10:01:00.000Z' }),
      mkEvent('state:completed', { state: 'completed' }, { ts: '2026-01-01T10:01:01.000Z', runId: 'run-1' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline).toHaveLength(5)
    expect(timeline[0].subjectType).toBe('run')
    expect(timeline[1].subjectType).toBe('task')
    expect(timeline[4].subjectType).toBe('run')
  })

  it('task:failed maps to state=failed', () => {
    const events = [
      mkEvent('task:failed', { taskId: 'tf', reason: 'boom' }, { threadId: 'tf' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline).toHaveLength(1)
    expect(timeline[0].state).toBe('failed')
  })

  it('state:failed run transition is captured', () => {
    const events = [
      mkEvent('state:failed', { state: 'failed' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline).toHaveLength(1)
    expect(timeline[0].state).toBe('failed')
    expect(timeline[0].subjectType).toBe('run')
  })

  it('unknown event types are ignored', () => {
    const events = [
      mkEvent('tool_call', { tool: 'read' }),
      mkEvent('agent_started', { agent: 'gemini' }),
      mkEvent('run:error', { error: 'oops' }),
    ]
    expect(stateTimeline(events)).toHaveLength(0)
  })

  it('at and subjectId are correctly populated', () => {
    const ts = '2026-04-28T12:00:00.000Z'
    const events = [
      mkEvent('state:executing', { state: 'executing' }, { ts, runId: 'my-run' }),
    ]
    const timeline = stateTimeline(events)
    expect(timeline[0].at).toBe(ts)
    expect(timeline[0].subjectId).toBe('my-run')
  })
})

// ---------------------------------------------------------------------------
// Round-trip test: EventRow[] → toProjectionEvents → projections
// ---------------------------------------------------------------------------

describe('round-trip from EventRow fixture', () => {
  it('complete fixture run produces correct projections', () => {
    // Simulate a run with: root task registered → running → child registered → completed, run completed
    const rows: EventRow[] = [
      mkEventRow('state:executing', { state: 'executing' }, { runId: 'fixture-run' }),
      mkEventRow('task:registered', { taskId: 'root', name: 'root-task' }, { threadId: 'root', runId: 'fixture-run' }),
      mkEventRow('task:ready', { taskId: 'root' }, { threadId: 'root', runId: 'fixture-run' }),
      mkEventRow('task:running', { taskId: 'root' }, { threadId: 'root', runId: 'fixture-run' }),
      mkEventRow('task:registered', { taskId: 'child-1', name: 'subtask', parentThreadId: 'root', parentTaskId: 'root' }, { threadId: 'child-1', runId: 'fixture-run' }),
      mkEventRow('task:running', { taskId: 'child-1' }, { threadId: 'child-1', runId: 'fixture-run' }),
      mkEventRow('task:complete', { taskId: 'child-1' }, { threadId: 'child-1', runId: 'fixture-run' }),
      mkEventRow('task:complete', { taskId: 'root' }, { threadId: 'root', runId: 'fixture-run' }),
      mkEventRow('state:completed', { state: 'completed' }, { runId: 'fixture-run' }),
      mkEventRow('token_usage', { agent: 'gemini', taskId: 'root', input: 500, output: 200, cached: 50 }, { runId: 'fixture-run' }),
    ]

    const events = toProjectionEvents(rows)

    // threadTree
    const tTree = threadTree(events)
    expect(tTree.roots).toHaveLength(1)
    expect(tTree.roots[0].threadId).toBe('root')
    expect(tTree.roots[0].children[0].threadId).toBe('child-1')

    // spanTree
    const sTree = spanTree(events)
    const rootSpan = sTree.byTaskId.get('root')
    const childSpan = sTree.byTaskId.get('child-1')
    expect(rootSpan?.state).toBe('completed')
    expect(childSpan?.state).toBe('completed')
    expect(rootSpan?.children[0].taskId).toBe('child-1')

    // tokenRollup
    const tokens = tokenRollup(events)
    expect(tokens.byAgent['gemini']?.input).toBe(500)
    expect(tokens.total.output).toBe(200)

    // stateTimeline
    const timeline = stateTimeline(events)
    const types = timeline.map(e => e.state)
    expect(types).toContain('executing')
    expect(types).toContain('completed')
    expect(types).toContain('registered')
    expect(types).toContain('running')
    // run completed should be last run-level entry
    const runEntries = timeline.filter(e => e.subjectType === 'run')
    expect(runEntries[runEntries.length - 1].state).toBe('completed')
  })

  it('partial-failure run: one task fails, run fails', () => {
    const rows: EventRow[] = [
      mkEventRow('state:executing', { state: 'executing' }, { runId: 'fail-run' }),
      mkEventRow('task:registered', { taskId: 'task-a', name: 'unstable' }, { threadId: 'task-a', runId: 'fail-run' }),
      mkEventRow('task:running', { taskId: 'task-a' }, { threadId: 'task-a', runId: 'fail-run' }),
      mkEventRow('task:failed', { taskId: 'task-a', reason: 'agent timeout' }, { threadId: 'task-a', runId: 'fail-run' }),
      mkEventRow('state:failed', { state: 'failed' }, { runId: 'fail-run' }),
    ]

    const events = toProjectionEvents(rows)

    const sTree = spanTree(events)
    expect(sTree.byTaskId.get('task-a')?.state).toBe('failed')

    const timeline = stateTimeline(events)
    const failedEntries = timeline.filter(e => e.state === 'failed')
    expect(failedEntries.length).toBeGreaterThanOrEqual(2) // task + run
    const runFail = failedEntries.find(e => e.subjectType === 'run')
    expect(runFail?.subjectId).toBe('fail-run')
  })
})
