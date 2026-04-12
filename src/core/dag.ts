import type { TaskSpec } from '../types/artifacts'

export class CycleError extends Error {
  constructor(cycle: string[]) {
    super(`Cycle detected in task DAG: ${cycle.join(' → ')}`)
    this.name = 'CycleError'
  }
}

export class MissingDependencyError extends Error {
  constructor(taskId: string, depId: string) {
    super(`Task '${taskId}' depends on '${depId}' which is not in the task list`)
    this.name = 'MissingDependencyError'
  }
}

export function buildDAG(tasks: TaskSpec[]): Map<string, TaskSpec> {
  const map = new Map<string, TaskSpec>()
  for (const task of tasks) {
    map.set(task.id, task)
  }
  // Validate all dependencies exist
  for (const task of tasks) {
    for (const dep of task.dependencies) {
      if (!map.has(dep)) {
        throw new MissingDependencyError(task.id, dep)
      }
    }
  }
  return map
}

export function topoSort(tasks: TaskSpec[]): TaskSpec[] {
  const dag = buildDAG(tasks)
  const visited = new Set<string>()
  const inStack = new Set<string>()
  const result: TaskSpec[] = []

  function visit(id: string, path: string[]): void {
    if (inStack.has(id)) {
      const cycleStart = path.indexOf(id)
      throw new CycleError([...path.slice(cycleStart), id])
    }
    if (visited.has(id)) return

    inStack.add(id)
    const task = dag.get(id)!
    for (const dep of task.dependencies) {
      visit(dep, [...path, id])
    }
    inStack.delete(id)
    visited.add(id)
    result.push(task)
  }

  for (const task of tasks) {
    visit(task.id, [])
  }

  return result
}

// Returns groups of tasks that can run in parallel (all deps in prior groups)
export function parallelBatches(tasks: TaskSpec[]): TaskSpec[][] {
  const sorted = topoSort(tasks)
  const completed = new Set<string>()
  const batches: TaskSpec[][] = []

  while (completed.size < sorted.length) {
    const batch = sorted.filter(
      t => !completed.has(t.id) && t.dependencies.every(dep => completed.has(dep))
    )
    if (batch.length === 0) {
      // Should not happen after topoSort, but guard anyway
      throw new Error('DAG scheduling stalled — possible unresolved cycle')
    }
    batches.push(batch)
    for (const t of batch) completed.add(t.id)
  }

  return batches
}
