/**
 * threadTree — derive the parent/child thread spawn tree from the event log.
 *
 * Source events:
 *   - `task:registered` — payload `{ taskId, name, parentThreadId? }`.
 *     RunBus.emitTask writes these with thread_id = taskId, so each node is
 *     self-identified. Parent relationship comes from the payload field
 *     `parentThreadId` if present (register_task wires it when ctx.session.threadId
 *     is set), or from the `thread_id` column acting as the node key.
 *
 * NOTE: The canonical parent→child relationship is stored in the SQLite `threads`
 * table (written by createThread in register-task.ts). Events carry the relationship
 * only when the producer includes `parentThreadId` in the payload. Until that wiring
 * is added on the producer side, `parentThreadId` will be absent and all threads
 * appear as roots. This projection is ready to consume the data once the producer
 * emits it — migration to full parent/child is a producer-side change only.
 */

import type { ProjectionEvent } from './types'

export interface ThreadNode {
  threadId: string
  name?: string
  parentThreadId?: string
  taskIds: string[]
  children: ThreadNode[]
}

export interface ThreadTree {
  roots: ThreadNode[]
  /** Flat lookup by threadId for O(1) access. */
  byThreadId: Map<string, ThreadNode>
}

/**
 * Build a thread spawn tree from a stream of ProjectionEvents.
 *
 * Reads `task:registered` events. Each such event contributes a thread node
 * identified by its `thread_id` column (= taskId in current RunBus.emitTask).
 * Parent/child wiring uses `payload.parentThreadId` when present.
 *
 * Pure function — no side effects, no I/O.
 */
export function threadTree(events: ProjectionEvent[]): ThreadTree {
  const byThreadId = new Map<string, ThreadNode>()

  // Pass 1: build flat node map
  for (const ev of events) {
    if (ev.type !== 'task:registered') continue
    const p = ev.payload as Record<string, unknown> | null | undefined
    const taskId = (p?.taskId as string | undefined) ?? ev.threadId ?? undefined
    if (!taskId) continue

    const nodeId = ev.threadId ?? taskId
    if (!byThreadId.has(nodeId)) {
      byThreadId.set(nodeId, {
        threadId: nodeId,
        name: p?.name as string | undefined,
        parentThreadId: p?.parentThreadId as string | undefined,
        taskIds: [],
        children: [],
      })
    }
    const node = byThreadId.get(nodeId)!
    if (taskId && !node.taskIds.includes(taskId)) {
      node.taskIds.push(taskId)
    }
  }

  // Pass 2: wire children
  const roots: ThreadNode[] = []
  for (const node of byThreadId.values()) {
    if (node.parentThreadId && byThreadId.has(node.parentThreadId)) {
      byThreadId.get(node.parentThreadId)!.children.push(node)
    } else {
      roots.push(node)
    }
  }

  return { roots, byThreadId }
}
