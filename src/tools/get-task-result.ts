import { getDagTaskByName, getDagTaskById } from '../memory/sqlite'
import type { ToolFn } from './index'

export function makeGetTaskResult(runId: string): ToolFn {
  return async (input) => {
    const { nameOrId } = input as { nameOrId: string }
    const task = getDagTaskByName(runId, nameOrId) ?? getDagTaskById(nameOrId)
    if (!task) return JSON.stringify({ error: `task not found: '${nameOrId}'` })
    if (task.status !== 'completed') {
      return JSON.stringify({ error: `task '${nameOrId}' not yet completed (status: ${task.status})` })
    }
    return JSON.stringify({
      taskId: task.taskId,
      name: task.name,
      status: task.status,
      diff: task.diff ?? null,
      summary: task.summary ?? null,
    })
  }
}
