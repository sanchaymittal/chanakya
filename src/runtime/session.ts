import fs from 'fs'
import path from 'path'
import { appendEvent, CURRENT_SCHEMA_VERSION, getTaskCompletePayload } from '../memory/sqlite'
import type { RunBus } from './run-bus'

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
  schema_version: number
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

  /**
   * @param runId   - The run identifier
   * @param taskId  - The task (thread) identifier
   * @param bus     - Optional RunBus for in-process event emission. Pass when Session runs
   *                  inside the orchestrator process (e.g. dispatchOneTask). Leave undefined
   *                  for sub-agent-stdio child processes: the bus is an in-memory EventEmitter
   *                  scoped to the orchestrator process and is not reachable across the
   *                  process boundary. Sub-agent events reach the orchestrator via JSONL/SQLite
   *                  polling until a cross-process transport (e.g. SSE observer) replaces it.
   */
  constructor(
    readonly runId: string,
    readonly taskId: string,
    private readonly bus?: RunBus
  ) {
    this.threadId = taskId
    this.sessionId = `${runId}:${taskId}`
  }

  append(type: string, payload: unknown): void {
    try {
      // Sync to SQLite for cross-agent querying.
      // appendEvent returns the autoincrement id — include it in bus payloads so
      // observers can use it as a cursor and deduplicate replay-vs-live at reconnect.
      let eventId = 0
      try {
        eventId = appendEvent(this.runId, type, payload, this.threadId)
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
        schema_version: CURRENT_SCHEMA_VERSION,
      }
      const file = path.join(dir, `${this.runId}.jsonl`)
      fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8')

      // Cache task_complete immediately so isComplete() can short-circuit without
      // re-reading the JSONL file on every poll.
      if (type === 'task_complete' && !this._complete) {
        this._complete = true
        this._summary = (payload as { summary?: string } | null | undefined)?.summary ?? ''
      }

      // Emit on the bus (in-process only, orchestrator path).
      // Use EventEmitter.emit directly — NOT bus.emitTask — to avoid a second SQLite write.
      // Sub-agent events that arrive via the per-run HTTP MCP server (mcp-server.ts) or the
      // stdio child process (subagent-mcp-stdio.ts) flow through Session.append in the
      // orchestrator process, so this emission reaches all in-process bus subscribers.
      // The `id` and `schema_version` fields are envelope metadata — `id` is the SQL row id
      // for deduplication at the replay→live boundary; `schema_version` lets consumers
      // detect payload shape changes without inspecting the payload itself.
      if (this.bus) {
        this.bus.emit(type, { id: eventId, taskId: this.taskId, threadId: this.threadId, payload, schema_version: CURRENT_SCHEMA_VERSION })
      }
    } catch (error) {
      console.error(`Error appending event to session ${this.sessionId}:`, error)
    }
  }

  // Terminal-once semantics: once any terminal event (task_complete or task_failed)
  // has been written, subsequent calls to either markComplete or markFailed are no-ops.
  // Both surfaces guard on `_complete` because the underlying event store
  // (appendEvent → SQLite autoincrement id) does no write-time dedup, and we want
  // exactly one terminal row in JSONL regardless of how many callers fire.
  markComplete(summary: string): void {
    if (this._complete) return
    this._complete = true
    this._summary = summary
    this.append('task_complete', { taskId: this.taskId, summary })
  }

  markFailed(reason: string): void {
    if (this._complete) return
    this._complete = true
    this._failed = true
    this._failureReason = reason
    this.append('task_failed', { reason })
  }

  isComplete(): boolean {
    if (this._complete) return true
    // Cross-process path: probe SQLite using the composite index on (thread_id, type).
    // O(log n) indexed lookup instead of O(polls × events) JSONL re-read.
    try {
      const payloadJson = getTaskCompletePayload(this.threadId)
      if (payloadJson !== null) {
        const payload = JSON.parse(payloadJson) as { summary?: string } | undefined
        this._complete = true
        this._summary = payload?.summary ?? ''
      }
    } catch {
      // SQLite unavailable (e.g. unit-test env without DB) — stay incomplete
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
