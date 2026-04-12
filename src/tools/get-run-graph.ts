import { getDagTasksByRun } from '../memory/sqlite'
import type { ToolFn } from './index'

export function makeGetRunGraph(runId: string): ToolFn {
  return async () => {
    const tasks = getDagTasksByRun(runId)
    return JSON.stringify({
      runId,
      tasks: tasks.map(t => ({
        taskId: t.taskId,
        name: t.name,
        status: t.status,
        dependsOn: t.dependsOn,
        summary: t.summary ?? null,
      })),
    })
  }
}
