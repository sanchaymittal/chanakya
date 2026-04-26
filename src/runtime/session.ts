import fs from 'fs'
import path from 'path'
import { appendEvent } from '../memory/sqlite'

function eventsDir(): string {
  return process.env.CHANAKYA_EVENTS_DIR ?? path.resolve('.chanakya/events')
}

export interface SessionEvent {
  runId: string
  threadId: string
  taskId: string
  type: string
  payload: unknown
  ts: string
}

/**
 * Typed payload for `run_complete` events written by the harness.
 * exit_code and signal are null when the process was terminated via
 * session completion (no OS-level exit observed).
 */
export interface RunCompletePayload {
  status: 'success' | 'failure'
  exit_code: number | null
  signal: string | null
  ts: string
}

export class Session {
  readonly sessionId: string
  readonly threadId: string

  private _complete = false
  private _summary = ''
  private _failed = false
  private _failureReason = ''

  constructor(
    readonly runId: string,
    readonly taskId: string
  ) {
    this.threadId = taskId
    this.sessionId = `${runId}:${taskId}`
  }

  append(type: string, payload: unknown): void {
    try {
      // Sync to SQLite for cross-agent querying
      try {
        appendEvent(this.runId, type, payload, this.threadId)
      } catch (sqliteError) {
        // Log but don't block the primary JSONL storage if SQLite fails (e.g. in unit tests)
        console.error(`SQLite appendEvent failed for session ${this.sessionId}:`, sqliteError)
      }

      const dir = eventsDir()
      fs.mkdirSync(dir, { recursive: true })
      const event: SessionEvent = {
        runId: this.runId,
        threadId: this.threadId,
        taskId: this.taskId,
        type,
        payload,
        ts: new Date().toISOString(),
      }
      const file = path.join(dir, `${this.runId}.jsonl`)
      fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8')
    } catch (error) {
      console.error(`Error appending event to session ${this.sessionId}:`, error)
    }
  }

  markComplete(summary: string): void {
    this._complete = true
    this._summary = summary
    this.append('task_complete', { taskId: this.taskId, summary })
  }

  markFailed(reason: string): void {
    this._complete = true
    this._failed = true
    this._failureReason = reason
    this.append('task_failed', { reason })
  }

  isComplete(): boolean {
    if (this._complete) return true
    // Check JSONL file for task_complete events written by a subprocess (e.g. stdio MCP server)
    const evs = this.events()
    const completed = evs.find(e => e.taskId === this.taskId && e.type === 'task_complete')
    if (completed) {
      const payload = completed.payload as { summary?: string } | undefined
      this._complete = true
      this._summary = payload?.summary ?? ''
    }
    return this._complete
  }

  isFailed(): boolean {
    return this._failed
  }

  get completionSummary(): string {
    return this._summary
  }

  get failureReason(): string {
    return this._failureReason
  }

  events(): SessionEvent[] {
    const file = path.join(eventsDir(), `${this.runId}.jsonl`)
    try {
      if (!fs.existsSync(file)) return []
      return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(l => {
          try {
            return JSON.parse(l) as SessionEvent
          } catch (error) {
            console.error(`Error parsing session event from file ${file}:`, error)
            return undefined // or handle as appropriate for your application
          }
        })
        .filter(Boolean) as SessionEvent[]
    } catch (error) {
      console.error(`Error reading session events from file ${file}:`, error)
      return []
    }
  }
}
