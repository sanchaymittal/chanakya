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
    // SQLite FIRST — source of truth
    appendEvent(this.runId, event, { taskId, ...payload })
    // Then notify listeners
    this.emit(event, taskId, payload)
  }
}
