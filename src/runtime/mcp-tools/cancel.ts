import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const def: ToolDefinition = {
  name: 'cancel',
  description: 'Cancel a run or specific task. v1: marks tasks as cancelled in graph state and records a reason; worker SIGTERM not yet implemented (workerPid not tracked on TaskNode), so a worker subprocess keeps running until it terminates on its own. v2 will add adapter-level kill. Returns the list of cancelled taskIds.',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      taskId: { type: 'string', description: 'Optional. If omitted, cancels all in-flight tasks for the run.' },
      reason: { type: 'string', description: 'Optional reason recorded as failureReason on cancelled tasks.' },
    },
    required: ['runId'],
  },
}

function makeHandler(server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const runId = String(input.runId ?? '')
    const taskId = input.taskId as string | undefined
    const reason = input.reason as string | undefined
    if (!runId) {
      return JSON.stringify({ status: 'failure', error: 'runId is required', cancelledTaskIds: [] })
    }
    const coord = server.coordinators().get(runId)
    if (!coord) {
      return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, cancelledTaskIds: [] })
    }
    try {
      const cancelledTaskIds = await coord.cancel({ runId, taskId, reason })
      return JSON.stringify({ status: 'success', cancelledTaskIds })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ status: 'failure', error: msg, cancelledTaskIds: [] })
    }
  }
}

export const cancelTool = { def, makeHandler }
