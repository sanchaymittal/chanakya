import { claimDagTask, getDagTaskById } from '../memory/sqlite'
import type { ToolFn } from './index'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'

export function makeClaimTask(bus: RunBus, graph: TaskGraph): ToolFn {
  return async (input, _ctx) => {
    const { taskId } = input as { taskId: string }

    const won = claimDagTask(taskId)

    if (won) {
      // Keep in-memory graph consistent with SQL
      const node = graph.get(taskId)
      if (node) {
        graph.transition(taskId, 'running')
      }
      bus.emitTask('task:running', taskId)
      return JSON.stringify({ ok: true, taskId })
    }

    // Claim failed — diagnose why
    const row = getDagTaskById(taskId)
    if (!row) {
      return JSON.stringify({ ok: false, reason: 'unknown', taskId })
    }
    return JSON.stringify({ ok: false, reason: row.status, taskId })
  }
}
