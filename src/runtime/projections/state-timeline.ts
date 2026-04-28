/**
 * stateTimeline — ordered log of run/task state transitions for audit and recovery.
 *
 * Source events:
 *   - `state:executing`, `state:reviewing`, `state:completed`, `state:failed`, `state:queued`
 *     → emitted by orchestrator.ts as `appendEvent(runId, \`state:${state}\`, { state })`.
 *     These are run-level transitions (no taskId in payload).
 *   - `task:registered`, `task:ready`, `task:running`, `task:complete`, `task:failed`
 *     → task-level transitions emitted by RunBus.emitTask.
 *
 * Each entry in the timeline carries the timestamp, new state, and the subject id
 * (runId from the event for run-level; taskId from payload for task-level).
 *
 * Pure function — no side effects, no I/O.
 */

import type { ProjectionEvent } from './types'

export type TimelineState =
  | 'queued'
  | 'executing'
  | 'reviewing'
  | 'completed'
  | 'failed'
  | 'registered'
  | 'ready'
  | 'running'

/** A single state transition entry in the timeline. */
export interface TimelineEntry {
  /** ISO timestamp from the event. */
  at: string
  /** The new state after this transition. */
  state: TimelineState
  /** Subject identifier: runId for run-level transitions, taskId for task-level. */
  subjectId: string
  /** 'run' or 'task' to disambiguate. */
  subjectType: 'run' | 'task'
}

/** Map from task:* bus event types to their timeline state. */
const TASK_EVENT_STATE: Record<string, TimelineState> = {
  'task:registered': 'registered',
  'task:ready': 'ready',
  'task:running': 'running',
  'task:complete': 'completed',
  'task:failed': 'failed',
}

/** Canonical run states emitted as `state:<value>`. */
const RUN_STATES = new Set<string>(['queued', 'executing', 'reviewing', 'completed', 'failed'])

/**
 * Build a state timeline from a stream of ProjectionEvents, ordered by event id (ascending).
 *
 * Pure function — no side effects, no I/O.
 */
export function stateTimeline(events: ProjectionEvent[]): TimelineEntry[] {
  const entries: TimelineEntry[] = []

  for (const ev of events) {
    // Run-level transitions: type = 'state:<runState>'
    if (ev.type.startsWith('state:')) {
      const statePart = ev.type.slice('state:'.length)
      if (RUN_STATES.has(statePart)) {
        const p = ev.payload as Record<string, unknown> | null | undefined
        entries.push({
          at: ev.ts,
          state: statePart as TimelineState,
          subjectId: ev.runId,
          subjectType: 'run',
        })
        // Also emit task-level if payload has taskId (covers emitTask writing state: prefix in future)
        if (p?.taskId && typeof p.taskId === 'string') {
          entries.push({
            at: ev.ts,
            state: statePart as TimelineState,
            subjectId: p.taskId,
            subjectType: 'task',
          })
        }
      }
      continue
    }

    // Task-level transitions from RunBus events
    const taskState = TASK_EVENT_STATE[ev.type]
    if (taskState) {
      const p = ev.payload as Record<string, unknown> | null | undefined
      const taskId = (p?.taskId as string | undefined) ?? ev.threadId
      if (taskId) {
        entries.push({
          at: ev.ts,
          state: taskState,
          subjectId: taskId,
          subjectType: 'task',
        })
      }
    }
  }

  // Events arrive ordered by id ASC from getEventsSince — preserve that order.
  return entries
}
