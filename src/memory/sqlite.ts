import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'
import type { RunState } from '../types/state'
import type { TaskNode, TaskStatus } from '../types/task'

let _db: Database.Database | null = null
let _currentDbPath: string | null = null

function getDb(): Database.Database {
  const dbPath = process.env.CHANAKYA_DB_PATH ?? path.resolve('.chanakya/db/chanakya.db')
  
  if (_db && _currentDbPath !== dbPath) {
    _db.close()
    _db = null
  }

  if (!_db) {
    _currentDbPath = dbPath
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    }
    _db = new Database(dbPath)
    _db.pragma('journal_mode = WAL')
    initSchema(_db)
    // Migration: add thread_id to events if not exists
    const eventsInfo = _db.prepare("PRAGMA table_info(events)").all() as any[]
    if (!eventsInfo.some(col => col.name === 'thread_id')) {
      _db.exec("ALTER TABLE events ADD COLUMN thread_id TEXT")
    }
    // Migration: add schema_version to events if not exists
    if (!eventsInfo.some(col => col.name === 'schema_version')) {
      _db.exec("ALTER TABLE events ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1")
    }
    // Migration: add composite index on events(thread_id, type) if not exists (idempotent)
    _db.exec("CREATE INDEX IF NOT EXISTS idx_events_thread_type ON events(thread_id, type)")
    // Migration: add base_branch to runs if not exists
    const runsInfo = _db.prepare("PRAGMA table_info(runs)").all() as any[]
    if (!runsInfo.some(col => col.name === 'base_branch')) {
      _db.exec("ALTER TABLE runs ADD COLUMN base_branch TEXT NOT NULL DEFAULT 'main'")
    }
    // Migration: add selection_meta to dag_tasks (JSON: { effort, intentCategory, constraints }) if not exists
    const dagInfo = _db.prepare("PRAGMA table_info(dag_tasks)").all() as any[]
    if (!dagInfo.some(col => col.name === 'selection_meta')) {
      _db.exec("ALTER TABLE dag_tasks ADD COLUMN selection_meta TEXT")
    }
  }
  return _db
}


function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      intent TEXT NOT NULL,
      base_branch TEXT NOT NULL DEFAULT 'main',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      state TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'implementer',
      cost_tokens INTEGER NOT NULL DEFAULT 0, -- estimated total token cost (input + output) for the task.
      created_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id)
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      thread_id TEXT,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      ts TEXT NOT NULL,
      schema_version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (run_id) REFERENCES runs(id)
    );

    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      parent_id TEXT,
      agent_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id),
      FOREIGN KEY (parent_id) REFERENCES threads(id)
    );
    CREATE INDEX IF NOT EXISTS idx_threads_run_id ON threads(run_id);
    CREATE INDEX IF NOT EXISTS idx_events_thread_type ON events(thread_id, type);

    CREATE TABLE IF NOT EXISTS dag_tasks (
      task_id        TEXT    PRIMARY KEY,
      run_id         TEXT    NOT NULL,
      name           TEXT    NOT NULL,
      intent         TEXT    NOT NULL,
      scope          TEXT,
      agent          TEXT,
      model          TEXT,
      depends_on     TEXT    NOT NULL DEFAULT '[]',
      status         TEXT    NOT NULL DEFAULT 'pending',
      diff           TEXT,
      summary        TEXT,
      failure_reason TEXT,
      selection_meta TEXT,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dag_tasks_run_id ON dag_tasks(run_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dag_tasks_run_name ON dag_tasks(run_id, name);

    CREATE TABLE IF NOT EXISTS token_usage (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id          TEXT    NOT NULL,
      task_id         TEXT,
      source          TEXT    NOT NULL,
      input_tokens    INTEGER NOT NULL DEFAULT 0,
      output_tokens   INTEGER NOT NULL DEFAULT 0,
      cached_tokens   INTEGER NOT NULL DEFAULT 0,
      ts              TEXT    NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id)
    );
    CREATE INDEX IF NOT EXISTS idx_token_usage_run_id ON token_usage(run_id);

    CREATE TABLE IF NOT EXISTS run_reviews (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id          TEXT    NOT NULL UNIQUE,
      metrics_json    TEXT    NOT NULL,
      judge_verdict   TEXT,
      judge_score     REAL,
      judge_reasoning TEXT,
      judge_model     TEXT,
      judged_at       TEXT,
      created_at      TEXT    NOT NULL,
      updated_at      TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_run_reviews_run_id ON run_reviews(run_id);
  `)
}

export interface RunRow {
  id: string
  state: RunState
  intent: string
  base_branch: string
  created_at: string
  updated_at: string
}

export interface TaskRow {
  id: string
  run_id: string
  state: string
  role: string
  cost_tokens: number // Estimated total token cost (input + output) for the task.
  created_at: string
}

export function createRun(id: string, intent: string, baseBranch = 'main'): void {
  const now = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO runs (id, state, intent, base_branch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'queued', intent, baseBranch, now, now)
}

export function updateRunState(id: string, state: RunState): void {
  getDb()
    .prepare('UPDATE runs SET state = ?, updated_at = ? WHERE id = ?')
    .run(state, new Date().toISOString(), id)
}

export function getRun(id: string): RunRow | undefined {
  return getDb().prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined
}

export function listRuns(): RunRow[] {
  return getDb().prepare('SELECT * FROM runs ORDER BY created_at DESC').all() as RunRow[]
}

export function createTask(taskId: string, runId: string, role: string): void {
  const now = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO tasks (id, run_id, state, role, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(taskId, runId, 'pending', role, now)
}

export function updateTaskState(taskId: string, state: string, costTokens?: number): void {
  if (costTokens !== undefined) {
    getDb()
      .prepare('UPDATE tasks SET state = ?, cost_tokens = ? WHERE id = ?')
      .run(state, costTokens, taskId)
  } else {
    getDb()
      .prepare('UPDATE tasks SET state = ? WHERE id = ?')
      .run(state, taskId)
  }
}

export function getRunTasks(runId: string): TaskRow[] {
  return getDb().prepare('SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at').all(runId) as TaskRow[]
}

/**
 * Append an event to the events table.
 * Returns the autoincrement id of the inserted row (monotonically increasing,
 * stable, usable as a cursor for getEventsSince).
 */
/** Current event schema version. Increment on breaking payload shape changes. */
export const CURRENT_SCHEMA_VERSION = 1

export function appendEvent(runId: string, type: string, payload: unknown, threadId?: string): number {
  const result = getDb()
    .prepare('INSERT INTO events (run_id, thread_id, type, payload, ts, schema_version) VALUES (?, ?, ?, ?, ?, ?)')
    .run(runId, threadId ?? null, type, JSON.stringify(payload), new Date().toISOString(), CURRENT_SCHEMA_VERSION)
  return Number(result.lastInsertRowid)
}

/**
 * Indexed probe: returns the JSON payload string of the first task_complete event
 * for the given thread_id, or null if none exists.
 * Uses the idx_events_thread_type composite index — O(log n) not O(events).
 */
export function getTaskCompletePayload(threadId: string): string | null {
  const row = getDb()
    .prepare("SELECT payload FROM events WHERE thread_id = ? AND type = 'task_complete' LIMIT 1")
    .get(threadId) as { payload: string } | undefined
  return row ? row.payload : null
}

export interface EventRow {
  id: number
  run_id: string
  thread_id: string | null
  type: string
  payload: string
  ts: string
  schema_version: number
}

/**
 * Cursor-based event read for a single run.
 *
 * Returns all events for `runId` with `id > sinceId`, ordered by id ascending.
 * If `sinceId` is omitted (or 0), returns all events from the beginning.
 *
 * Cross-run isolation is guaranteed by the `run_id = ?` predicate.
 */
export function getEventsSince(runId: string, sinceId = 0): EventRow[] {
  return getDb()
    .prepare('SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id ASC')
    .all(runId, sinceId) as EventRow[]
}

/**
 * Global cursor-based event read across ALL runs.
 *
 * Returns all events with `id > sinceId`, ordered by id ascending.
 * If `types` is provided, filters to those event types.
 */
export function getGlobalEventsSince(sinceId = 0, types?: string[]): EventRow[] {
  let query = 'SELECT * FROM events WHERE id > ?'
  const params: (string | number)[] = [sinceId]
  if (types && types.length > 0) {
    query += ` AND type IN (${types.map(() => '?').join(', ')})`
    params.push(...types)
  }
  query += ' ORDER BY id ASC'
  return getDb().prepare(query).all(...params) as EventRow[]
}

export function createThread(id: string, runId: string, parentId: string | null, agentName: string): void {
  const now = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO threads (id, run_id, parent_id, agent_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, runId, parentId, agentName, 'active', now, now)
}

export function updateThreadStatus(id: string, status: string): void {
  getDb()
    .prepare('UPDATE threads SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, new Date().toISOString(), id)
}

export function getThread(id: string): any | undefined {
  return getDb().prepare('SELECT * FROM threads WHERE id = ?').get(id)
}

export function getRunThreads(runId: string): any[] {
  return getDb().prepare('SELECT * FROM threads WHERE run_id = ? ORDER BY created_at').all(runId)
}

export function getThreadEvents(threadId: string): any[] {
  return getDb().prepare('SELECT * FROM events WHERE thread_id = ? ORDER BY ts').all(threadId)
}

export function getRunEvents(runId: string, limit = 100): EventRow[] {
  return getDb()
    .prepare('SELECT * FROM events WHERE run_id = ? ORDER BY ts DESC LIMIT ?')
    .all(runId, limit) as EventRow[]
}

export function closeDb(): void {
  if (_db) {
    _db.close()
    _db = null
  }
}

export interface TokenUsageRow {
  id: number
  run_id: string
  task_id: string | null
  source: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  ts: string
}

export interface TokenSourceSummary {
  source: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  count: number
}

export interface TokenSummary {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  by_source: TokenSourceSummary[]
}

export function insertTokenUsage(
  runId: string,
  taskId: string | null,
  source: string,
  tokens: { input_tokens: number; output_tokens: number; cached_tokens: number }
): void {
  const now = new Date().toISOString()
  getDb()
    .prepare('INSERT INTO token_usage (run_id, task_id, source, input_tokens, output_tokens, cached_tokens, ts) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(runId, taskId, source, tokens.input_tokens, tokens.output_tokens, tokens.cached_tokens, now)
}

export function getRunTokenSummary(runId: string): TokenSummary | null {
  const rows = getDb()
    .prepare(`
      SELECT source, SUM(input_tokens) as input_tokens, SUM(output_tokens) as output_tokens, SUM(cached_tokens) as cached_tokens, COUNT(*) as count
      FROM token_usage
      WHERE run_id = ?
      GROUP BY source
    `)
    .all(runId) as TokenSourceSummary[]

  if (rows.length === 0) return null

  const summary: TokenSummary = {
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    by_source: rows,
  }

  for (const row of rows) {
    summary.input_tokens += Number(row.input_tokens ?? 0)
    summary.output_tokens += Number(row.output_tokens ?? 0)
    summary.cached_tokens += Number(row.cached_tokens ?? 0)
  }

  return summary
}

export function getRunTokenDetail(runId: string): TokenUsageRow[] {
  return getDb()
    .prepare('SELECT * FROM token_usage WHERE run_id = ? ORDER BY ts ASC')
    .all(runId) as TokenUsageRow[]
}

export function insertDagTask(task: TaskNode, runId: string): void {
  const selectionMeta =
    task.spec.effort || task.spec.intentCategory || task.spec.constraints || task.spec.publishMode
      ? JSON.stringify({
          effort: task.spec.effort,
          intentCategory: task.spec.intentCategory,
          constraints: task.spec.constraints,
          publishMode: task.spec.publishMode,
        })
      : null
  getDb()
    .prepare(`
      INSERT INTO dag_tasks
        (task_id, run_id, name, intent, scope, agent, model, depends_on,
         status, diff, summary, failure_reason, selection_meta, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      task.taskId,
      runId,
      task.name,
      task.spec.intent,
      task.spec.scope ? JSON.stringify(task.spec.scope) : null,
      task.spec.agent ?? null,
      task.spec.model ?? null,
      JSON.stringify(task.dependsOn),
      task.status,
      task.diff ?? null,
      task.summary ?? null,
      task.failureReason ?? null,
      selectionMeta,
      task.createdAt,
      task.updatedAt,
    )
}

export function updateDagTaskStatus(
  taskId: string,
  status: TaskStatus,
  extra: { diff?: string; summary?: string; failureReason?: string } = {}
): void {
  const result = getDb()
    .prepare(`
      UPDATE dag_tasks
      SET status = ?, diff = COALESCE(?, diff), summary = COALESCE(?, summary),
          failure_reason = COALESCE(?, failure_reason), updated_at = ?
      WHERE task_id = ?
    `)
    .run(
      status,
      extra.diff ?? null,
      extra.summary ?? null,
      extra.failureReason ?? null,
      Date.now(),
      taskId,
    )
  if (result.changes === 0) throw new Error(`updateDagTaskStatus: task not found: ${taskId}`)
}

function rowToTaskNode(row: Record<string, unknown>): TaskNode {
  const meta = row.selection_meta
    ? (JSON.parse(row.selection_meta as string) as {
        effort?: TaskNode['spec']['effort']
        intentCategory?: TaskNode['spec']['intentCategory']
        constraints?: TaskNode['spec']['constraints']
        publishMode?: TaskNode['spec']['publishMode']
      })
    : {}
  return {
    taskId: row.task_id as string,
    name: row.name as string,
    spec: {
      name: row.name as string,
      intent: row.intent as string,
      scope: row.scope ? JSON.parse(row.scope as string) : undefined,
      // agent values are only written by insertDagTask which enforces the union at compile time
      agent: row.agent as TaskNode['spec']['agent'],
      model: row.model as string | undefined,
      effort: meta.effort,
      intentCategory: meta.intentCategory,
      constraints: meta.constraints,
      publishMode: meta.publishMode,
    },
    dependsOn: JSON.parse(row.depends_on as string),
    status: row.status as TaskStatus,
    diff: (row.diff as string | null) ?? undefined,
    summary: (row.summary as string | null) ?? undefined,
    failureReason: (row.failure_reason as string | null) ?? undefined,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  }
}

export function getDagTaskById(taskId: string): TaskNode | undefined {
  const row = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE task_id = ?')
    .get(taskId) as Record<string, unknown> | undefined
  return row ? rowToTaskNode(row) : undefined
}

export function getDagTaskByName(runId: string, name: string): TaskNode | undefined {
  const row = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE run_id = ? AND name = ?')
    .get(runId, name) as Record<string, unknown> | undefined
  return row ? rowToTaskNode(row) : undefined
}

export function getDagTasksByRun(runId: string): TaskNode[] {
  const rows = getDb()
    .prepare('SELECT * FROM dag_tasks WHERE run_id = ? ORDER BY created_at')
    .all(runId) as Record<string, unknown>[]
  return rows.map(rowToTaskNode)
}

/**
 * Atomic ready → running claim. Returns true if this caller won the claim
 * (task existed and was in 'ready' state), false otherwise.
 */
export function claimDagTask(taskId: string): boolean {
  const result = getDb()
    .prepare(`UPDATE dag_tasks SET status='running', updated_at=? WHERE task_id=? AND status='ready'`)
    .run(Date.now(), taskId)
  return result.changes === 1
}

export function countCompletedDagTasks(runId: string): number {
  const row = getDb()
    .prepare(`SELECT COUNT(*) as cnt FROM dag_tasks WHERE run_id=? AND status='completed'`)
    .get(runId) as { cnt: number }
  return row.cnt
}

// ---------------------------------------------------------------------------
// Run reviews — derived quality metrics + optional LLM-judge verdict per run.
// One row per run (UNIQUE run_id). The deterministic `metrics_json` column is
// always populated; the judge_* columns are filled lazily by `chanakya analysis
// <runId> --judge`.
// ---------------------------------------------------------------------------

export interface RunReviewRow {
  id: number
  run_id: string
  metrics_json: string
  judge_verdict: string | null
  judge_score: number | null
  judge_reasoning: string | null
  judge_model: string | null
  judged_at: string | null
  created_at: string
  updated_at: string
}

/**
 * Insert or update the deterministic-metrics part of a review for a run.
 * Preserves any existing judge fields (verdict/score/reasoning/model/judged_at).
 */
export function upsertRunReviewMetrics(runId: string, metricsJson: string): void {
  const now = new Date().toISOString()
  getDb()
    .prepare(`
      INSERT INTO run_reviews (run_id, metrics_json, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        metrics_json = excluded.metrics_json,
        updated_at   = excluded.updated_at
    `)
    .run(runId, metricsJson, now, now)
}

/** Update the LLM-judge fields for a run review. Row must already exist. */
export function updateRunReviewJudge(
  runId: string,
  verdict: string,
  score: number,
  reasoning: string,
  model: string,
): void {
  const now = new Date().toISOString()
  getDb()
    .prepare(`
      UPDATE run_reviews
      SET judge_verdict = ?, judge_score = ?, judge_reasoning = ?, judge_model = ?,
          judged_at = ?, updated_at = ?
      WHERE run_id = ?
    `)
    .run(verdict, score, reasoning, model, now, now, runId)
}

export function getRunReview(runId: string): RunReviewRow | undefined {
  return getDb()
    .prepare(`SELECT * FROM run_reviews WHERE run_id = ?`)
    .get(runId) as RunReviewRow | undefined
}

export function listRunReviews(limit = 20): RunReviewRow[] {
  return getDb()
    .prepare(`SELECT * FROM run_reviews ORDER BY updated_at DESC LIMIT ?`)
    .all(limit) as RunReviewRow[]
}
