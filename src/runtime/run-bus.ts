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
    // SQLite FIRST (better-sqlite3 is synchronous — write is durable before emit fires)
    appendEvent(this.runId, event, { taskId, ...payload })
    this.emit(event, taskId, payload)
  }
}
