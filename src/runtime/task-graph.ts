import type { TaskSpec, TaskNode, TaskStatus } from '../types/task'

export class TaskGraphCycleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskGraphCycleError'
  }
}

export class TaskGraphDuplicateNameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskGraphDuplicateNameError'
  }
}

export class TaskGraph {
  private _nodes = new Map<string, TaskNode>()
  private _byName = new Map<string, string>()   // name → taskId

  add(taskId: string, spec: TaskSpec, dependsOn: string[]): void {
    // Duplicate name check
    if (this._byName.has(spec.name)) {
      throw new TaskGraphDuplicateNameError(`duplicate task name: '${spec.name}'`)
    }

    // Self-reference check
    if (dependsOn.includes(taskId)) {
      throw new TaskGraphCycleError(`cycle detected: task depends on itself`)
    }

    // Transitive cycle check: can we reach taskId from any of its deps?
    for (const depId of dependsOn) {
      if (this._reachable(depId, taskId, new Set())) {
        throw new TaskGraphCycleError(`cycle detected involving ${taskId}`)
      }
    }

    const node: TaskNode = {
      taskId,
      name: spec.name,
      spec,
      dependsOn,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this._nodes.set(taskId, node)
    this._byName.set(spec.name, taskId)
  }

  // DFS: can we reach `target` starting from `from`?
  private _reachable(from: string, target: string, visited: Set<string>): boolean {
    if (from === target) return true
    if (visited.has(from)) return false
    visited.add(from)
    const node = this._nodes.get(from)
    if (!node) return false
    return node.dependsOn.some(dep => this._reachable(dep, target, visited))
  }

  transition(taskId: string, to: TaskStatus): void {
    const node = this._nodes.get(taskId)
    if (!node) throw new Error(`TaskGraph: unknown taskId ${taskId}`)
    node.status = to
    node.updatedAt = Date.now()
  }

  readyTasks(): TaskNode[] {
    return Array.from(this._nodes.values()).filter(n => n.status === 'ready')
  }

  isDone(): boolean {
    if (this._nodes.size === 0) return false
    return Array.from(this._nodes.values()).every(
      n => n.status === 'completed' || n.status === 'failed' || n.status === 'cancelled'
    )
  }

  get(nameOrId: string): TaskNode | undefined {
    return this._nodes.get(nameOrId)
      ?? this._nodes.get(this._byName.get(nameOrId) ?? '')
  }

  allNodes(): TaskNode[] {
    return Array.from(this._nodes.values())
  }

  dependentsOf(taskId: string): TaskNode[] {
    return Array.from(this._nodes.values()).filter(
      n => n.dependsOn.includes(taskId)
    )
  }

  depsCompleted(taskId: string): boolean {
    const node = this._nodes.get(taskId)
    if (!node) return false
    return node.dependsOn.every(depId => {
      const dep = this._nodes.get(depId)
      return dep?.status === 'completed'
    })
  }
}
