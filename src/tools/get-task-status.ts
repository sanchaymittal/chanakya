import { getDagTaskByName, getDagTaskById } from '../memory/sqlite'
import type { ToolFn } from './index'

export function makeGetTaskStatus(runId: string): ToolFn {
  return async (input) => {
    const { nameOrId } = input as { nameOrId: string }
    const task = getDagTaskByName(runId, nameOrId) ?? getDagTaskById(nameOrId)
    if (!task) return JSON.stringify({ error: `task not found: '${nameOrId}'` })
    return JSON.stringify({ taskId: task.taskId, name: task.name, status: task.status })
  }
}
