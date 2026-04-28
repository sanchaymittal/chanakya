/**
 * spanTree — task-level tree with state + timing, suitable for trace UIs.
 *
 * Source events (all keyed by payload.taskId or thread_id):
 *   - `task:registered`  → creates the span node
 *   - `task:ready`       → marks state = 'ready'
 *   - `task:running`     → marks state = 'running'; sets startedAt
 *   - `task:complete`    → marks state = 'completed'; sets completedAt
 *   - `task:failed`      → marks state = 'failed';    sets completedAt
 *
 * Parent/child: `payload.parentTaskId` when present, else `thread_id` heuristic
 * (same note as threadTree — producer must emit parentTaskId for full wiring).
 *
 * Pure function — no side effects, no I/O.
 */

import type { ProjectionEvent } from './types'

export type SpanState = 'registered' | 'ready' | 'running' | 'completed' | 'failed'

export interface SpanNode {
  taskId: string
  name?: string
  state: SpanState
  parentTaskId?: string
  startedAt?: string
  completedAt?: string
  children: SpanNode[]
}

export interface SpanTree {
  roots: SpanNode[]
  /** Flat lookup by taskId for O(1) access. */
  byTaskId: Map<string, SpanNode>
}

function extractTaskId(ev: ProjectionEvent): string | undefined {
  const p = ev.payload as Record<string, unknown> | null | undefined
  return (p?.taskId as string | undefined) ?? ev.threadId ?? undefined
}

/**
 * Build a task span tree from a stream of ProjectionEvents.
 *
 * Pure function — no side effects, no I/O.
 */
export function spanTree(events: ProjectionEvent[]): SpanTree {
  const byTaskId = new Map<string, SpanNode>()

  function getOrCreate(taskId: string, name?: string, parentTaskId?: string): SpanNode {
    if (!byTaskId.has(taskId)) {
      byTaskId.set(taskId, {
        taskId,
        state: 'registered',
        name,
        parentTaskId,
        children: [],
      })
    }
    return byTaskId.get(taskId)!
  }

  for (const ev of events) {
    const p = ev.payload as Record<string, unknown> | null | undefined
    const taskId = extractTaskId(ev)
    if (!taskId) continue

    switch (ev.type) {
      case 'task:registered': {
        const node = getOrCreate(
          taskId,
          p?.name as string | undefined,
          p?.parentTaskId as string | undefined,
        )
        if (p?.name) node.name = p.name as string
        if (p?.parentTaskId) node.parentTaskId = p.parentTaskId as string
        break
      }
      case 'task:ready': {
        getOrCreate(taskId).state = 'ready'
        break
      }
      case 'task:running': {
        const node = getOrCreate(taskId)
        node.state = 'running'
        if (!node.startedAt) node.startedAt = ev.ts
        break
      }
      case 'task:complete': {
        const node = getOrCreate(taskId)
        node.state = 'completed'
        node.completedAt = ev.ts
        break
      }
      case 'task:failed': {
        const node = getOrCreate(taskId)
        node.state = 'failed'
        node.completedAt = ev.ts
        break
      }
    }
  }

  // Wire children
  const roots: SpanNode[] = []
  for (const node of byTaskId.values()) {
    if (node.parentTaskId && byTaskId.has(node.parentTaskId)) {
      byTaskId.get(node.parentTaskId)!.children.push(node)
    } else {
      roots.push(node)
    }
  }

  return { roots, byTaskId }
}
