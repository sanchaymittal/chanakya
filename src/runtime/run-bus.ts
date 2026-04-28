import { EventEmitter } from 'events'
import { appendEvent } from '../memory/sqlite'

export type BusEvent =
  | 'task:registered'
  | 'task:ready'
  | 'task:running'
  | 'task:decision'
  | 'task:complete'
  | 'task:failed'

export type AnyListener = (event: string, ...args: unknown[]) => void

export class RunBus extends EventEmitter {
  private readonly _anyListeners: AnyListener[] = []

  constructor(readonly runId: string) {
    super()
  }

  /** Subscribe to ALL events emitted by this bus, regardless of event name. */
  onAny(listener: AnyListener): void {
    this._anyListeners.push(listener)
  }

  /** Unsubscribe a previously registered wildcard listener. */
  offAny(listener: AnyListener): void {
    const idx = this._anyListeners.indexOf(listener)
    if (idx !== -1) this._anyListeners.splice(idx, 1)
  }

  /** Number of active wildcard listeners (used for leak-detection in tests). */
  get anyListenerCount(): number {
    return this._anyListeners.length
  }

  override emit(event: string | symbol, ...args: unknown[]): boolean {
    // Notify wildcard listeners first (synchronous, same order as EventEmitter)
    if (typeof event === 'string') {
      for (const l of this._anyListeners) {
        try { l(event, ...args) } catch { /* individual listener errors must not break the bus */ }
      }
    }
    return super.emit(event, ...args)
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
