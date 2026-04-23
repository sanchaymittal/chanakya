import type { ToolFn } from './index'
import { getThreadEvents } from '../memory/sqlite'

export const sessionRead: ToolFn = async (input) => {
  const { sessionId } = input as { sessionId: string }
  // sessionId format: "runId:taskId"
  const parts = sessionId.split(':')
  const taskId = parts[parts.length - 1] // works for "taskId" or "runId:taskId"

  if (!taskId) {
    return JSON.stringify({ events: [] })
  }

  try {
    const events = getThreadEvents(taskId)
    return JSON.stringify({ events })
  } catch {
    return JSON.stringify({ events: [] })
  }
}
