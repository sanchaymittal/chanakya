import type { ToolFn } from './index'
import { Session } from '../runtime/session'

export const sessionRead: ToolFn = async (input) => {
  const { sessionId } = input as { sessionId: string }
  // sessionId format: "runId:taskId"
  const [runId, taskId] = sessionId.split(':')
  if (!runId || !taskId) {
    return JSON.stringify({ events: [] })
  }
  // Create a temporary Session to read its events from JSONL
  const tempSession = new Session(runId, taskId)
  try {
    const events = tempSession.events()
    return JSON.stringify({ events })
  } catch {
    return JSON.stringify({ events: [] })
  }
}
