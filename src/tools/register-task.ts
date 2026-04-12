import { v4 as uuidv4 } from 'uuid'
import { insertDagTask, updateDagTaskStatus } from '../memory/sqlite'
import { TaskGraphCycleError, TaskGraphDuplicateNameError } from '../runtime/task-graph'
import type { ToolFn } from './index'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'
import type { TaskSpec, TaskNode } from '../types/task'

export function makeRegisterTask(bus: RunBus, graph: TaskGraph, runId: string): ToolFn {
  return async (input) => {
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

    // Write to SQLite FIRST (source of truth)
    const now = Date.now()
    const node: TaskNode = graph.get(taskId)!
    insertDagTask({ ...node, createdAt: now, updatedAt: now }, runId)

    // Emit registration
    bus.emitTask('task:registered', taskId, { name: spec.name })

    // Evaluate readiness
    const isReady = resolvedDeps.length === 0 || graph.depsCompleted(taskId)
    const newStatus = isReady ? 'ready' : 'blocked'
    graph.transition(taskId, newStatus)
    updateDagTaskStatus(taskId, newStatus)

    // Emit ready or blocked
    if (isReady) {
      bus.emitTask('task:ready', taskId, { name: spec.name })
    }

    return JSON.stringify({ taskId, name: spec.name })
  }
}
