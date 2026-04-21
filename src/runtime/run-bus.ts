import { EventEmitter } from 'events'
import { appendEvent } from '../memory/sqlite'

export type BusEvent =
  | 'task:registered'
  | 'task:ready'
  | 'task:running'
  | 'task:complete'
  | 'task:failed'

export class RunBus extends EventEmitter {
  constructor(readonly runId: string) {
    super()
  }

  emitTask(event: BusEvent, taskId: string, payload: Record<string, unknown> = {}): void {
    try {
      // SQLite FIRST (better-sqlite3 is synchronous — write is durable before emit fires)
      appendEvent(this.runId, event, { taskId, ...payload }, taskId)
    } catch (error) {
      console.error(`Error appending event for run ${this.runId}, task ${taskId}:`, error)
      // Decide if you want to re-throw or just log and continue.
      // For now, we'll just log and continue to avoid blocking the bus.
    }
    this.emit(event, taskId, payload)
  }
}
