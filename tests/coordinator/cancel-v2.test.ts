/**
 * cancel v2 — wiring tests for RunCoordinator.cancel() → adapter.cancel()
 * via the AbortController signal threaded through dispatchOneTask.
 *
 * These exercise the contract added in P43:
 *   - cancel() aborts an in-flight task's AbortController BEFORE marking
 *     graph state, so the dispatch loop sees the abort and can shut down
 *   - cancel() on an already-terminal task is a no-op
 *   - run-level cancel (no taskId) aborts every non-terminal task
 *   - cancel() is idempotent if called twice
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'
import type { TaskGraph } from '../../src/runtime/task-graph'

type CoordinatorInternals = {
  _graph: TaskGraph
  _taskAborters: Map<string, AbortController>
  _runState: 'idle' | 'running' | 'completed'
  _runId: string
}

function asInternals(c: RunCoordinator): CoordinatorInternals {
  return c as unknown as CoordinatorInternals
}

function seedRunningTask(c: RunCoordinator, taskId: string, name?: string) {
  const finalName = name ?? `task-${taskId}`
  const internals = asInternals(c)
  internals._graph.add(taskId, {
    name: finalName,
    intent: 'test',
    agent: 'auto',
    publishMode: 'none',
  }, [])
  internals._graph.transition(taskId, 'ready')
  internals._graph.transition(taskId, 'running')
  const aborter = new AbortController()
  internals._taskAborters.set(taskId, aborter)
  return aborter
}

describe('RunCoordinator.cancel — v2 abort wiring', () => {
  let coord: RunCoordinator

  beforeEach(async () => {
    coord = new RunCoordinator()
    // initialize() touches SQLite; mock the run/thread writers via a fresh
    // memory env. We bypass by initializing internals directly for unit
    // isolation — every test below only exercises the cancel/abort contract.
    const internals = asInternals(coord)
    internals._runId = 'run-v2'
    internals._runState = 'running'
    // _graph + _taskAborters already initialized to empty in the field
    // declarations on the class.
  })

  it('aborts the AbortController for an in-flight task before mutating graph state', async () => {
    const aborter = seedRunningTask(coord, 'task-a')
    expect(aborter.signal.aborted).toBe(false)

    const cancelled = await coord.cancel({ runId: 'run-v2', taskId: 'task-a' })

    expect(aborter.signal.aborted).toBe(true)
    expect(cancelled).toEqual(['task-a'])
    expect(asInternals(coord)._graph.get('task-a')?.status).toBe('cancelled')
    expect(asInternals(coord)._graph.get('task-a')?.failureReason).toBe('cancelled')
  })

  it('records the supplied reason on the cancelled node', async () => {
    seedRunningTask(coord, 'task-b')
    await coord.cancel({ runId: 'run-v2', taskId: 'task-b', reason: 'user-cancel' })
    expect(asInternals(coord)._graph.get('task-b')?.failureReason).toBe('user-cancel')
  })

  it('is a no-op for an already-terminal task (no abort emitted)', async () => {
    const aborter = seedRunningTask(coord, 'task-c')
    asInternals(coord)._graph.transition('task-c', 'completed')

    const abortSpy = vi.spyOn(aborter, 'abort')
    const cancelled = await coord.cancel({ runId: 'run-v2', taskId: 'task-c' })

    expect(abortSpy).not.toHaveBeenCalled()
    expect(cancelled).toEqual([])
  })

  it('run-level cancel (no taskId) aborts every non-terminal task', async () => {
    const a1 = seedRunningTask(coord, 't1')
    const a2 = seedRunningTask(coord, 't2')
    // mark t2 already-completed
    asInternals(coord)._graph.transition('t2', 'completed')

    const cancelled = await coord.cancel({ runId: 'run-v2' })

    expect(a1.signal.aborted).toBe(true)
    expect(a2.signal.aborted).toBe(false)
    expect(cancelled).toEqual(['t1'])
  })

  it('is idempotent — second cancel on an already-cancelled task is a no-op', async () => {
    const aborter = seedRunningTask(coord, 'task-d')

    const first = await coord.cancel({ runId: 'run-v2', taskId: 'task-d' })
    const second = await coord.cancel({ runId: 'run-v2', taskId: 'task-d' })

    expect(first).toEqual(['task-d'])
    expect(second).toEqual([])
    expect(aborter.signal.aborted).toBe(true)
  })

  it('cancels with no aborter registered (terminal-window race) still marks graph state', async () => {
    const internals = asInternals(coord)
    // Simulate the case where the dispatch already returned and removed its
    // aborter — the node is still in 'running' status because the bus event
    // handlers haven't fired yet.
    internals._graph.add('task-e', {
      name: 'orphan',
      intent: 'test',
      agent: 'auto',
      publishMode: 'none',
    }, [])
    internals._graph.transition('task-e', 'ready')
    internals._graph.transition('task-e', 'running')
    // No aborter inserted — this is the terminal-window race case.

    const cancelled = await coord.cancel({ runId: 'run-v2', taskId: 'task-e' })

    expect(cancelled).toEqual(['task-e'])
    expect(asInternals(coord)._graph.get('task-e')?.status).toBe('cancelled')
  })
})
