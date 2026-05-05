import { v4 as uuidv4 } from 'uuid'
import { insertDagTask, createThread, getThread } from '../memory/sqlite'
import { TaskGraphCycleError, TaskGraphDuplicateNameError } from '../runtime/task-graph'
import type { ToolFn } from './index'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { TaskSpec, TaskNode } from '../types/task'

export function makeRegisterTask(bus: RunBus, graph: TaskGraph, runId: string): ToolFn {
  return async (input, ctx) => {
    const { spec, dependsOn = [] } = input as { spec: TaskSpec; dependsOn?: string[] }

    // Resolve dependsOn names → taskIds
    const resolvedDeps: string[] = []
    for (const nameOrId of dependsOn) {
      const node = graph.get(nameOrId)
      if (!node) {
        return JSON.stringify({ error: `unknown task name: '${nameOrId}'` })
      }
      resolvedDeps.push(node.taskId)
    }

    const taskId = uuidv4()

    // Add to in-memory graph (cycle + duplicate detection)
    try {
      graph.add(taskId, spec, resolvedDeps)
    } catch (err) {
      if (err instanceof TaskGraphCycleError) {
        return JSON.stringify({ error: `cycle detected: ${(err as Error).message}` })
      }
      if (err instanceof TaskGraphDuplicateNameError) {
        return JSON.stringify({ error: `duplicate task name: '${spec.name}'` })
      }
      throw err
    }

    // Evaluate readiness BEFORE persisting (SQLite gets the final status from the start)
    const isReady = resolvedDeps.length === 0 || graph.depsCompleted(taskId)
    const newStatus = isReady ? 'ready' : 'blocked'

    // Transition in-memory graph
    graph.transition(taskId, newStatus)

    // Write to SQLite with final status (source of truth, written once)
    const now = Date.now()
    // Safe: graph.add() guarantees node exists
    const node: TaskNode = graph.get(taskId)!
    insertDagTask({ ...node, createdAt: now, updatedAt: now }, runId)

    // Create thread for the task — throw if caller passes an unknown threadId (invariant violation)
    if (ctx.session?.threadId && !getThread(ctx.session.threadId)) {
      throw new Error(`register_task called with unknown threadId: ${ctx.session.threadId}`)
    }
    const parentThreadId = ctx.session?.threadId ?? null
    createThread(taskId, runId, parentThreadId, spec.agent ?? 'auto')

    // Emit registration (SQLite is already consistent)
    bus.emitTask('task:registered', taskId, {
      name: spec.name,
      ...(parentThreadId ? { parentThreadId } : {})
    })

    // Emit ready if applicable
    if (isReady) {
      bus.emitTask('task:ready', taskId, { name: spec.name })
    }

    return JSON.stringify({ taskId, name: spec.name })
  }
}
