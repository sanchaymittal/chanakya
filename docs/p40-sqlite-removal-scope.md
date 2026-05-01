# Phase 40: SQLite Removal Scope (fs-first migration)

This document enumerates every SQLite call site in the Chanakya repository to scope a full filesystem-first migration, removing all SQLite dependencies and hybrid storage patterns.

## Verdict labels

- `MIGRATE` — preserve behavior, move from SQLite to filesystem (JSON/JSONL/lock files).
- `DERIVE-ON-READ` — drop the persisted form; recompute from JSONL events on demand.
- `DELETE` — remove the call site outright; no replacement needed.
- `INVESTIGATE-VESTIGIAL` — call site fires in some flows but observable contribution to outcomes is unproven; produce a behavioral test (does removing it break a real `chanakya run`?) before resolving to MIGRATE/DERIVE-ON-READ/DELETE.
- `REPURPOSE` — keep the symbol/env-var, retarget it from a single DB file to the `.chanakya/` filesystem root.

## Evidence baseline (2026-05-01)

The active workspace DB is `.chanakya/db/chanakya.db` (default in `getDb()` at `src/memory/sqlite.ts:10`, repo-relative). The legacy paths `~/.chanakya/chanakya.db` and `.chanakya/chanakya.db` are 0-byte stubs — they are NOT the live DB. Live row counts on the active DB:

```
events:        190
dag_tasks:       4
threads:         8
token_usage:     9
runs:            4
tasks:           0   <-- never written; `tasks` table is vestigial
run_reviews:    (varies; populated by `chanakya analysis`)
```

Recent event-type histogram (chronological, last ~4 runs): `tool_call/tool_result` (66 each), `task:decision` (9), `agent_started` (9), `salvage:skipped` (7), `task:running` / `task:registered` / `task:ready` / `state:executing` (4 each), `task_complete` / `task:failed` / `task:complete` / `subtask_complete` / `subtask_failed` / `state:failed` (2 each). This proves `appendEvent`, `insertDagTask`, `createThread`, `insertTokenUsage`, `createRun`, `updateRunState`, `updateThreadStatus`, `updateDagTaskStatus` all fire in real flows.

---

## 1. Definitions in `src/memory/sqlite.ts`

### src/memory/sqlite.ts:10 — getDb
- Caller chain: every other export in this file calls `getDb()` to lazily open the `better-sqlite3` Database.
- Live or vestigial: Live. Default DB path is `path.resolve('.chanakya/db/chanakya.db')`; verified non-zero (307 KB on 2026-05-01) and updated within the same minute as a fresh `chanakya run`.
- Verdict: DELETE
- Notes: Remove entire file after migration; the `CHANAKYA_DB_PATH` env-var entry point is REPURPOSED elsewhere (see `src/agents/claude-agent.ts:49`).

### src/memory/sqlite.ts:52 — initSchema
- Caller chain: `getDb` -> `initSchema` (one-shot table-create on first connect).
- Live or vestigial: Live. Defines `runs`, `tasks`, `events`, `threads`, `dag_tasks`, `token_usage`, `run_reviews`. Note that `tasks` (legacy V1 task tracker) has 0 rows on the active DB — schema lives but the table is vestigial.
- Verdict: DELETE
- Notes: Schema replaced by JSONL structural definitions and TypeScript interfaces under `.chanakya/runs/<id>/`.

### src/memory/sqlite.ts:165 — createRun
- Caller chain: `chanakya run` CLI -> `src/cli/commands/run.ts:run` -> `src/core/orchestrator.ts:34 run()` -> `createRun(runId, intent, baseBranch)`. Also `chanakya serve` MCP -> `src/runtime/chanakaya-stdio-server.ts:71 _startRun` -> `createRun`. Also from `RunCoordinator.run` at `src/coordinator/run-coordinator.ts:183`.
- Live or vestigial: Live. 4 rows in `runs` table.
- Verdict: MIGRATE
- Notes: Store run metadata in `.chanakya/runs/<id>/run.json` (single record per directory).

### src/memory/sqlite.ts:172 — updateRunState
- Caller chain: `chanakya run` -> `src/core/orchestrator.ts:41,93 run()/resume()` -> `updateRunState`.
- Live or vestigial: Live. `state:executing`/`state:failed` events fire 4×/2× per recent histogram, paired with `updateRunState` calls.
- Verdict: MIGRATE
- Notes: State updates must be atomic in JSONL or run-specific `run.json`.

### src/memory/sqlite.ts:178 — getRun
- Caller chain: `chanakya status` -> `src/cli/commands/status.ts` -> `getRun`. `chanakya tokens` -> `src/cli/commands/tokens.ts:14` -> `getRun`. `chanakya run --resume` -> `src/core/orchestrator.ts:87 resume()` -> `getRun`. Also `RunCoordinator.resume` at `src/coordinator/run-coordinator.ts:236`.
- Live or vestigial: Live. Reads existence + `base_branch`.
- Verdict: MIGRATE
- Notes: Read from `.chanakya/runs/<id>/run.json`.

### src/memory/sqlite.ts:182 — listRuns
- Caller chain: `chanakya status` (no args) -> `src/cli/commands/status.ts` -> `listRunsFromDb`. `chanakya usage` -> `src/observability/usage/run-aggregator.ts:235` -> `listRuns`.
- Live or vestigial: Live. Backs run-history listing.
- Verdict: DERIVE-ON-READ
- Notes: Scan `.chanakya/runs/` directory entries; no central index needed.

### src/memory/sqlite.ts:186 — createTask
- Caller chain: NONE.
- Live or vestigial: Vestigial. `grep -rn "createTask" src/ | grep -v "src/memory/sqlite.ts"` returns no hits. The `tasks` table has 0 rows in the active DB. This is V1 task-tracker leftover, superseded by `dag_tasks`.
- Verdict: DELETE
- Notes: Drop with the `tasks` table.

### src/memory/sqlite.ts:193 — updateTaskState
- Caller chain: NONE.
- Live or vestigial: Vestigial. `grep -rn "updateTaskState" src/ | grep -v "src/memory/sqlite.ts"` returns no hits. Same V1 leftover as `createTask`.
- Verdict: DELETE
- Notes: Drop with the `tasks` table.

### src/memory/sqlite.ts:205 — getRunTasks
- Caller chain: `chanakya status <runId>` -> `src/cli/commands/status.ts:26` -> `getRunTasks(runId)`.
- Live or vestigial: Vestigial-by-data. Although `chanakya status` calls it, the `tasks` table has 0 rows — the function returns `[]` in every real run. The status command's task panel is effectively dead UI fed by V1 schema.
- Verdict: DELETE
- Notes: Replace status-command task panel with `dag_tasks` derivation (or drop the panel until migration is done).

### src/memory/sqlite.ts:215 — CURRENT_SCHEMA_VERSION
- Caller chain: `src/runtime/session.ts:3,82` (sets `schema_version` field on emitted JSONL events).
- Live or vestigial: Live.
- Verdict: MIGRATE
- Notes: Move constant to a non-SQLite module (e.g. `src/runtime/session.ts` itself) so the JSONL writer no longer imports from `memory/sqlite`.

### src/memory/sqlite.ts:217 — appendEvent
- Caller chain: Multiple writers, all triggered by `chanakya run`:
  - `src/core/orchestrator.ts:43,81,95,101,138 run()/resume()` — run-lifecycle events (`state:*`, `run:error`, `run:resuming`).
  - `src/runtime/run-bus.ts:50 emitTask` — every bus event re-persisted.
  - `src/runtime/session.ts:67 Session.append` — agent-side event stream.
  - `src/agents/select.ts:155 selectModel` — `task:decision` for cache-hit + cache-miss branches.
  - `src/coordinator/run-coordinator.ts:374,418 _handleTaskComplete/_handleTaskFailed` — `subtask_complete`/`subtask_failed`.
- Live or vestigial: Live. 190 rows in `events` table; the dominant write path.
- Verdict: MIGRATE
- Notes: Reader `getEventsSince` is MIGRATE — cannot delete the writer while a reader stays. Replace with `mempalace.emit` or direct JSONL append; the cross-process replay path (observer-server) depends on this writer's row-id sequence.

### src/memory/sqlite.ts:229 — getTaskCompletePayload
- Caller chain: `chanakya run` -> `src/runtime/session.ts:128 Session.isComplete()` -> `getTaskCompletePayload(threadId)`. Used as a cross-process probe so a sub-agent stdio child can detect `task_complete` written by another process.
- Live or vestigial: Live. Indexed lookup on `(thread_id, type)` composite index.
- Verdict: MIGRATE
- Notes: Replace with a `.chanakya/runs/<runId>/threads/<threadId>/complete.json` sentinel file — or grep the run's `events.jsonl` for the matching `task_complete` line.

### src/memory/sqlite.ts:254 — getEventsSince
- Caller chain: `chanakya usage` -> `src/observability/usage/run-aggregator.ts:245` -> `getEventsSince`. Also `chanakya observe` (replay) -> `src/runtime/observer-server.ts:188` -> `getEventsSince(runId, sinceId)`.
- Live or vestigial: Live. Used for token attribution and SSE replay cursor.
- Verdict: MIGRATE
- Notes: JSONL sequential read with cursor (line offset). Stable monotonic event id required so SSE consumers can resume.

### src/memory/sqlite.ts:260 — createThread
- Caller chain: `chanakya run` -> `RunCoordinator.run` at `src/coordinator/run-coordinator.ts:189,214` (coordinator + root). `chanakya serve` -> `RunCoordinator.initialize` at `src/coordinator/run-coordinator.ts:53` (coord thread) and `RunCoordinator.spawnTask` at `:103` (per-spawned task). MCP `register_task` tool -> `src/tools/register-task.ts:56` -> `createThread`.
- Live or vestigial: Live. 8 rows in `threads` table.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: All callers are inside RunCoordinator + `register_task` tool. Threads are a logical grouping; the in-process `RunBus`/`TaskGraph` already track parent/child via `taskId`/`payload`. Investigation: comment out `createThread`/`getThread`/`updateThreadStatus`/`getRunThreads` writes in a smoke `chanakya run "hi"`; if the observer's threads panel and the `register_task` invariant check (`getThread(parentThreadId)`) are the only breakages, downgrade to DERIVE-ON-READ (re-derive from event payloads). If `task:decision` source attribution (which captures `threadId`) needs the row, MIGRATE to `.chanakya/runs/<id>/threads.json`.

### src/memory/sqlite.ts:267 — updateThreadStatus
- Caller chain: `chanakya run` -> `RunCoordinator._spawnTask/_handleTaskComplete/_handleTaskFailed` at `src/coordinator/run-coordinator.ts:309,370,413`. `chanakya serve` -> `RunCoordinator.spawnTask` at `:104`.
- Live or vestigial: Live (writes fire) but read by only `getThread`/`getRunThreads` whose own value is unproven.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `createThread` investigation; same probe.

### src/memory/sqlite.ts:273 — getThread
- Caller chain: `chanakya run` -> `RunCoordinator._handleTaskComplete/_handleTaskFailed` at `src/coordinator/run-coordinator.ts:372,415` (read `parent_id` to attribute `subtask_complete`/`subtask_failed`). MCP `register_task` -> `src/tools/register-task.ts:52` (invariant check on caller-provided `threadId`).
- Live or vestigial: Live read path.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Both consumers can be served by an in-memory `Map<threadId, parentThreadId>` populated on `createThread`. Probe: replace SQL read with the map; verify `subtask_complete` events still fire and `register_task` invariant still rejects unknown threads.

### src/memory/sqlite.ts:277 — getRunThreads
- Caller chain: `chanakya threads <run-id>` CLI -> `src/cli/commands/threads.ts:7` -> `getRunThreads`. Also observer-server snapshot at `src/coordinator/run-coordinator.ts:58,194,250` -> `getRunThreads(runId)` (renders the SSE/observer threads panel).
- Live or vestigial: Live but its UI is only the `chanakya threads` command and the observer dashboard.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Same investigation as `createThread`. If thread plumbing turns out to be cosmetic, DERIVE-ON-READ from events JSONL (group events by `threadId`).

### src/memory/sqlite.ts:281 — getThreadEvents
- Caller chain: `chanakya run` -> `RunCoordinator._handleTaskComplete` at `src/coordinator/run-coordinator.ts:357` (extracts `task_complete.payload.summary`). `RunCoordinator.resume` at `src/coordinator/run-coordinator.ts:269` (replay-on-resume to detect interrupted tasks). `chanakya serve` MCP `get_thread_events` tool -> `src/runtime/chanakaya-stdio-server.ts:208` (dynamic `require`). MCP `session_read` tool -> `src/tools/session-read.ts:15`.
- Live or vestigial: Live across run, resume, and MCP host paths.
- Verdict: MIGRATE
- Notes: JSONL events file is already partitioned by `runId`; filter by `threadId` field to derive thread-scoped events. No need for SQLite when JSONL has the same data.

### src/memory/sqlite.ts:285 — getRunEvents
- Caller chain: NONE.
- Live or vestigial: Vestigial. `grep -rn "getRunEvents" src/ | grep -v "src/memory/sqlite.ts"` returns no hits.
- Verdict: DELETE
- Notes: Drop the export.

### src/memory/sqlite.ts:291 — closeDb
- Caller chain: `grep -rn "closeDb" src/ | grep -v "src/memory/sqlite.ts"` returns no hits in src; only used by tests during teardown.
- Live or vestigial: Vestigial in production; live in test harness.
- Verdict: DELETE
- Notes: Drop with the SQLite module.

### src/memory/sqlite.ts:324 — insertTokenUsage
- Caller chain: `chanakya run` -> `src/runtime/harness.ts:162` (subagent path: `subagent:<agent.name>`). MCP `report_tokens` tool -> `src/tools/report-tokens.ts:11` (harness self-reporting; called by sub-agents over MCP).
- Live or vestigial: Live. 9 rows in `token_usage` table.
- Verdict: DERIVE-ON-READ
- Notes: Token data already lives in agent-side stores: `~/.gemini/tmp/<runId>-*/chats/*.json` (Gemini), `~/.claude/projects/<repo>/<sessionId>.jsonl` (Claude), opencode session DB (see `src/observability/usage/providers/opencode.ts`). Do NOT duplicate into a new `.chanakya/runs/<id>/tokens.jsonl`; instead extend `run-aggregator` providers to read from existing per-agent stores. The `report_tokens` MCP write becomes a no-op (or routes to the corresponding provider cache).

### src/memory/sqlite.ts:337 — getRunTokenSummary
- Caller chain: `chanakya status` -> `src/cli/commands/status.ts` -> `getRunTokenSummary`. `chanakya usage` -> `src/observability/usage/run-aggregator.ts:268` -> `getRunTokenSummary(run.id)`.
- Live or vestigial: Live for cost display.
- Verdict: DERIVE-ON-READ
- Notes: Sum from per-agent stores (see `insertTokenUsage` notes); no separate persistence needed.

### src/memory/sqlite.ts:361 — getRunTokenDetail
- Caller chain: `chanakya tokens <run-id>` CLI -> `src/cli/commands/tokens.ts:20` -> `getRunTokenDetail(runId)`.
- Live or vestigial: Live for breakdown UI.
- Verdict: DERIVE-ON-READ
- Notes: Same as summary; per-row data must come from agent provider stores, not a `token_usage` table.

### src/memory/sqlite.ts:367 — insertDagTask
- Caller chain: `chanakya run` -> `RunCoordinator.run` at `src/coordinator/run-coordinator.ts:212` (root task) and `RunCoordinator.spawnTask` at `:101` (MCP fan-out). MCP `register_task` tool -> `src/tools/register-task.ts:49` -> `insertDagTask`.
- Live or vestigial: Live. 4 rows; `task:registered` events fire 4× in recent histogram. `register_task` MCP tool is invoked by agents (5 hits in events payload search).
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: The in-memory `TaskGraph` is the actual source of truth during a run; SQLite `dag_tasks` is a sidecar mirror used only by `RunCoordinator.resume()` (rehydration). Investigation: does any production flow actually `chanakya resume` after a crash? The 0-byte legacy DB stubs at `~/.chanakya/chanakya.db` and `.chanakya/chanakya.db` indicate that for ~2 weeks the workspace ran without persistence in those locations and runs still completed. If the answer is "resume is never used", DELETE the writer; otherwise MIGRATE to `.chanakya/runs/<id>/dag.json`. Probe: `git log --since='2 weeks ago' --grep='resume' src/` + `grep -rn "resume" src/cli/`; if no real usage, delete.

### src/memory/sqlite.ts:402 — updateDagTaskStatus
- Caller chain: `chanakya run` -> `RunCoordinator._spawnTask/_handleTaskComplete/_handleTaskFailed/_handleTaskReady` at `src/coordinator/run-coordinator.ts:308,366,390,412`. Also `RunCoordinator.resume` at `:274` (resets interrupted `running` -> `ready`).
- Live or vestigial: Live.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `insertDagTask`; same probe.

### src/memory/sqlite.ts:457 — getDagTaskById
- Caller chain: MCP `claim_task` tool diagnostic path -> `src/tools/claim-task.ts:23` (returns reason on claim failure). MCP `get_task_status` tool -> `src/tools/get-task-status.ts:7`. MCP `get_task_result` tool -> `src/tools/get-task-result.ts:7`.
- Live or vestigial: Live.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: All consumers are MCP tools that could be served from `TaskGraph.get(taskId)` in memory. Coupled with `insertDagTask` investigation.

### src/memory/sqlite.ts:464 — getDagTaskByName
- Caller chain: MCP `get_task_status` -> `src/tools/get-task-status.ts:7`. MCP `get_task_result` -> `src/tools/get-task-result.ts:7`.
- Live or vestigial: Live.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Same as `getDagTaskById`.

### src/memory/sqlite.ts:471 — getDagTasksByRun
- Caller chain: MCP `get_run_graph` tool -> `src/tools/get-run-graph.ts:6`. `RunCoordinator.resume` at `src/coordinator/run-coordinator.ts:257` (rehydrate graph).
- Live or vestigial: Live.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Same as `insertDagTask`. If resume is never used in production, DELETE; if it is, MIGRATE.

### src/memory/sqlite.ts:482 — claimDagTask
- Caller chain: MCP `claim_task` tool -> `src/tools/claim-task.ts:10` -> `claimDagTask(taskId)`. The atomic `UPDATE ... WHERE status='ready'` is the cross-process compare-and-swap that lets parallel sub-agents claim ready DAG nodes without collision.
- Live or vestigial: Live IF parallel-fan-out via `register_task` + `claim_task` is exercised. Recent histogram shows `task:registered` 4× and `task:running` 4× (matching), suggesting all 4 claims succeeded. No `claim_task ok:false` evidence in current DB.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: The atomic-claim guarantee matters only for cross-process parallelism. In-process, `TaskGraph.transition` already races-safe on a single thread. Investigation: do real flows ever spawn two sub-agents racing for the same `ready` node? If not (single-claimer model: coordinator picks, then dispatches), this is overengineered. If yes (agent-driven self-claim across processes), MIGRATE to `fs.rename` of a per-task `<taskId>.lock` file. Cheap probe: grep `claim_task` event payloads for `ok:false` outcomes.

### src/memory/sqlite.ts:489 — countCompletedDagTasks
- Caller chain: `chanakya run` finalization -> `src/runtime/drift-canary.ts:15 assertDriftCanary(runId)` -> `countCompletedDagTasks`. Compares SQL `dag_tasks.status='completed'` count vs. JSONL `task_complete` count and warns on divergence.
- Live or vestigial: Live as a divergence canary.
- Verdict: DELETE
- Notes: The drift canary exists only because of dual-store hybrid (SQL + JSONL). After fs-first migration there is one source of truth; the canary becomes meaningless. Delete `drift-canary.ts` along with this export.

### src/memory/sqlite.ts:520 — upsertRunReviewMetrics
- Caller chain: `chanakya analysis <run-id>` -> `src/observability/analysis/analyzer.ts:66` -> `upsertRunReviewMetrics(runId, JSON.stringify(metrics))`.
- Live or vestigial: Live (when `analysis` command is invoked; rows accumulate over time).
- Verdict: MIGRATE
- Notes: Write to `.chanakya/runs/<id>/review.json`.

### src/memory/sqlite.ts:534 — updateRunReviewJudge
- Caller chain: `chanakya analysis <run-id> --judge` -> `src/observability/analysis/analyzer.ts:71` -> `updateRunReviewJudge(runId, verdict, score, reasoning, model)`.
- Live or vestigial: Live (judge path).
- Verdict: MIGRATE
- Notes: Patch the same `.chanakya/runs/<id>/review.json` with judge fields.

### src/memory/sqlite.ts:552 — getRunReview
- Caller chain: `chanakya analysis <run-id>` -> `src/observability/analysis/analyzer.ts:82 readReview` -> `getRunReview(runId)`. Also called inline at `analyzer.ts:44` via `readReview` to re-print the persisted row.
- Live or vestigial: Live.
- Verdict: MIGRATE
- Notes: Read from `.chanakya/runs/<id>/review.json`.

### src/memory/sqlite.ts:558 — listRunReviews
- Caller chain: `chanakya analysis list [--last N]` -> `src/cli/commands/analysis.ts:14,59` -> `listRunReviews(limit)`.
- Live or vestigial: Live.
- Verdict: DERIVE-ON-READ
- Notes: Iterate `.chanakya/runs/*/review.json`; sort by `updated_at` field; slice top-N. No central index needed.

---

## 2. Consumers (call sites outside `src/memory/sqlite.ts`)

### src/core/orchestrator.ts:34,41,43,81,87,93,95,101,138 — createRun/updateRunState/appendEvent/getRun
- Caller chain: `chanakya run` -> `src/cli/commands/run.ts:run` -> `src/core/orchestrator.ts:run()` (writes `createRun`, `updateRunState`, `appendEvent('state:*')`, `appendEvent('run:error')`). `chanakya run --resume` -> `src/cli/commands/run.ts:resume` -> `orchestrator.ts:resume()` (reads `getRun`, then writes lifecycle events).
- Live or vestigial: Live. Top-of-tree run lifecycle.
- Verdict: MIGRATE
- Notes: Consumers move with their definitions. Replace `appendEvent` with JSONL append; replace `createRun/updateRunState/getRun` with `run.json` read/write.

### src/runtime/run-bus.ts:50 — appendEvent (in `emitTask`)
- Caller chain: Every `emitTask('task:*', taskId, payload)` call across the orchestrator and coordinator funnels through here. `chanakya run` -> dozens of bus emissions per run (registered/ready/running/complete/failed/decision).
- Live or vestigial: Live; primary write driver of the events table.
- Verdict: MIGRATE
- Notes: Line 49 is only a comment ("SQLite FIRST"); the actual call is at line 50. Coupled with `appendEvent` writer verdict — readers (`getEventsSince`, `getThreadEvents`, observer-server replay) all stay MIGRATE, so this writer must MIGRATE too. Replace with direct JSONL append.

### src/runtime/session.ts:67 — appendEvent (in `Session.append`)
- Caller chain: `chanakya run` -> `Harness.run` -> sub-agent stdio child -> `Session.append(type, payload)` for every typed event the agent emits (tool_call, tool_result, agent_started, task_complete, etc.).
- Live or vestigial: Live; co-driver of the events table along with `RunBus`.
- Verdict: MIGRATE
- Notes: Already double-writes JSONL at `src/runtime/session.ts:84-85` (`fs.appendFileSync` to `<runId>.jsonl`). After migration, the JSONL write IS the source of truth; the SQLite call goes away. But the writer line itself must MIGRATE in lockstep with the read path.

### src/runtime/session.ts:128 — getTaskCompletePayload (in `Session.isComplete`)
- Caller chain: `chanakya run` -> `Harness.run` poll loop -> `session.isComplete()` -> `getTaskCompletePayload(threadId)` (cross-process probe so a sub-agent stdio child can detect completion written by another process).
- Live or vestigial: Live. Documented as "indexed lookup on `(thread_id, type)` composite index — O(log n) not O(polls × events)".
- Verdict: MIGRATE
- Notes: Replace with a per-thread sentinel `<threadId>.complete` file or a tail-grep of the JSONL events file with a remembered offset.

### src/runtime/drift-canary.ts:3,15 — countCompletedDagTasks
- Caller chain: `chanakya run` finalization -> `RunCoordinator._finishRun` -> `assertDriftCanary(runId)` -> `countCompletedDagTasks`.
- Live or vestigial: Live but solely a divergence warning between SQL and JSONL.
- Verdict: DELETE
- Notes: Drift canary is meaningful only while two stores exist. After fs-first migration there is one store; the entire `drift-canary.ts` module is deleted.

### src/runtime/chanakaya-stdio-server.ts:6,71 — createRun (`_startRun`)
- Caller chain: `chanakya serve` (MCP stdio) -> `ChanakayaStdioServer._startRun(input)` -> `createRun(runId, intent, baseBranch)` -> `new RunCoordinator(); coordinator.initialize(...)`.
- Live or vestigial: Live whenever Chanakya runs as MCP server (host-driven flow).
- Verdict: MIGRATE
- Notes: `_startRun` writes the same `runs` row that orchestrator's `createRun` writes elsewhere. After migration, write `.chanakya/runs/<id>/run.json` once and reuse from both entry points.

### src/runtime/chanakaya-stdio-server.ts:208 — getThreadEvents (dynamic require in `_getThreadEvents`)
- Caller chain: `chanakya serve` -> MCP host calls `get_thread_events` tool -> `ChanakayaStdioServer._getThreadEvents(threadId)` -> `require('../memory/sqlite')` -> `getThreadEvents(threadId)`.
- Live or vestigial: Live for MCP host workflows that introspect a thread mid-run.
- Verdict: MIGRATE
- Notes: Dynamic `require` (not top-of-file `import`) suggests it was added later to avoid circular import. After migration, replace with a JSONL filter of the run's events file by `threadId`. Move the import to top-of-file once the SQLite dependency is gone.

### src/runtime/observer-server.ts:7,188 — getEventsSince
- Caller chain: `chanakya run` -> `RunCoordinator.run` -> `new ObserverServer(...).start()` -> SSE client connects with `?cursor=N` -> `getEventsSince(runId, sinceId)`.
- Live or vestigial: Live for `chanakya observe` and any external dashboard subscriber.
- Verdict: MIGRATE
- Notes: Replace with cursor-based JSONL read. Each line gets a stable monotonic `id` (from in-memory counter or fs offset) so SSE clients can resume.

### src/runtime/harness.ts:12,162 — insertTokenUsage (subagent path)
- Caller chain: `chanakya run` -> `RunCoordinator._spawnTask` -> `dispatchOneTask` -> `Harness.run` -> on subagent exit, parse stdout for tokens (`parseClaudeTokens` / `parseOpencodeTokens` / zeros for `ag`) -> `insertTokenUsage(session.runId, session.taskId, 'subagent:<name>', tokens)`.
- Live or vestigial: Live; populates 9 rows currently. But token data is already cached by each agent's own store (Gemini chats JSON, Claude project JSONL, opencode session DB).
- Verdict: DERIVE-ON-READ
- Notes: Same rationale as the `insertTokenUsage` definition — do not duplicate into a new file; teach `run-aggregator` providers to map runId/taskId -> agent store.

### src/agents/select.ts:12,155 — appendEvent (`task:decision`)
- Caller chain: `chanakya run` -> `RunCoordinator._spawnTask` -> `dispatchOneTask` -> `selectAgent`/`selectModel` -> on cache hit, `appendEvent(opts.runId, 'task:decision', { ..., source: 'cache-hit', candidates: [], weights }, opts.threadId)`. Cache-miss branch likewise emits a `task:decision` with full candidates/weights.
- Live or vestigial: Live. 9 `task:decision` rows in recent histogram, matching 9 selection events.
- Verdict: MIGRATE
- Notes: Same MIGRATE policy as all `appendEvent` writers — paired with reader chains (observer SSE, run-aggregator).

### src/agents/claude-agent.ts:49 — CHANAKYA_DB_PATH
- Caller chain: `chanakya run` -> `Harness.run` (Claude path) -> `ClaudeAgent.spawn` builds the subprocess env, computing `dbPath = process.env.CHANAKYA_DB_PATH ?? path.resolve('.chanakya/db/chanakya.db')` and passing it to the stdio sub-server so the sub-agent can connect to the same DB.
- Live or vestigial: Live. Even when `CHANAKYA_DB_PATH` is unset, the code synthesizes a default repo-relative path; every Claude subprocess inherits this.
- Verdict: REPURPOSE
- Notes: Per existing doc line 9 ("DB path refs (`CHANAKYA_DB_PATH`) to be repurposed for `.chanakya/` root"), the env var lives on as `CHANAKYA_HOME`/`CHANAKYA_RUNS_DIR` (or similar) pointing at the fs root, not a single DB file. Internal-consistency fix: do NOT delete the env-var plumbing; rename and retarget. The subprocess-env passing logic in `claude-agent.ts` stays; only the value's meaning changes.

### src/coordinator/run-coordinator.ts:53 — createThread (coordinator thread, headless `initialize`)
- Caller chain: `chanakya serve` -> `ChanakayaStdioServer._startRun` -> `RunCoordinator.initialize(options)` -> `createThread(coordThreadId, runId, null, 'coordinator')`.
- Live or vestigial: Live in MCP path.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `createThread` definition.

### src/coordinator/run-coordinator.ts:101 — insertDagTask (in `spawnTask`, MCP fan-out)
- Caller chain: `chanakya serve` MCP `spawn_agent` tool -> `RunCoordinator.spawnTask` -> `insertDagTask(this._graph.get(taskId)!, this._runId)`.
- Live or vestigial: Live in MCP path.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `insertDagTask` definition.

### src/coordinator/run-coordinator.ts:103,104 — createThread, updateThreadStatus (MCP fan-out)
- Caller chain: same as :101 -> `createThread(taskId, runId, parentThreadId ?? null, agentType)` then `updateThreadStatus(taskId, 'running')`.
- Live or vestigial: Live in MCP path.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `createThread`.

### src/coordinator/run-coordinator.ts:183 — createRun (CLI path, V2 coordinator)
- Caller chain: `chanakya run` -> `src/cli/commands/run.ts` -> ... -> `RunCoordinator.run({ intent, baseBranch })` -> `if (!options.runId) createRun(this._runId, options.intent)`. The orchestrator's `createRun` and the coordinator's `createRun` are alternate entry points to the same row.
- Live or vestigial: Live.
- Verdict: MIGRATE
- Notes: Same as the orchestrator path; collapse to one writer when migrating to `run.json`.

### src/coordinator/run-coordinator.ts:189,194,212,214 — createThread, getRunThreads, insertDagTask, createThread (CLI path, root task)
- Caller chain: `RunCoordinator.run` builds the coordinator thread (`:189`), starts ObserverServer with a `getRunThreads` snapshot accessor (`:194`), inserts root DAG task (`:212`), creates thread for root (`:214`).
- Live or vestigial: Live for every CLI run.
- Verdict: see per-symbol verdicts (createThread/getRunThreads/insertDagTask = INVESTIGATE-VESTIGIAL; coupled with the V2-coordinator value-prop investigation).

### src/coordinator/run-coordinator.ts:236,250,257,269 — getRun, getRunThreads, getDagTasksByRun, getThreadEvents (resume path)
- Caller chain: `chanakya run --resume <runId>` -> `RunCoordinator.resume(runId)` -> `getRun(runId)` for `base_branch`, `getRunThreads(runId)` for the observer snapshot, `getDagTasksByRun(runId)` to rehydrate the in-memory graph, `getThreadEvents(task.taskId)` to detect interrupted tasks lacking a `task_complete` event.
- Live or vestigial: Live IF resume is exercised. Per investigation note in `insertDagTask`, this is the entire reason `dag_tasks` exists.
- Verdict: per-symbol (getRun = MIGRATE; getRunThreads/getDagTasksByRun/getThreadEvents = INVESTIGATE-VESTIGIAL or MIGRATE depending on resume usage probe).

### src/coordinator/run-coordinator.ts:308,309,357,366,370,372,374,390,412,413,415,418 — updateDagTaskStatus, updateThreadStatus, getThreadEvents, updateDagTaskStatus, updateThreadStatus, getThread, appendEvent, updateDagTaskStatus, updateDagTaskStatus, updateThreadStatus, getThread, appendEvent
- Caller chain: `chanakya run` -> `RunCoordinator._spawnTask` (`:308,309` set running). `_handleTaskComplete` (`:357` reads thread events for summary; `:366` updates task to completed; `:370` updates thread to completed; `:372` reads thread parent; `:374` emits `subtask_complete` event; `:390` updates blocked->ready peers). `_handleTaskFailed` (`:412,413` set failed; `:415,418` parent attribution + `subtask_failed`).
- Live or vestigial: Live (multi-call hot-path).
- Verdict: appendEvent = MIGRATE; updateDagTaskStatus/getThread/getThreadEvents = INVESTIGATE-VESTIGIAL or MIGRATE (per-symbol).

### src/runtime/projections/types.ts:8 — `import type { EventRow } from '../../memory/sqlite'`
- Caller chain: type-only import; the projection types (run/task views) re-use the EventRow shape.
- Live or vestigial: Live as a type, not a runtime call.
- Verdict: MIGRATE
- Notes: Move the `EventRow` interface to a non-SQLite module (e.g. `src/runtime/events.ts`) so consumers don't need to import from `memory/sqlite` after deletion.

### src/observability/usage/run-aggregator.ts:6,235,245,268 — listRuns, getEventsSince, getRunTokenSummary
- Caller chain: `chanakya usage` CLI -> `runAggregator.aggregate()` -> `listRuns()` -> for each run: `getEventsSince(run.id, 0)` to collect tool_calls/tool_results, `getRunTokenSummary(run.id)` for input/output/cached totals.
- Live or vestigial: Live.
- Verdict: per-symbol (listRuns = DERIVE-ON-READ from FS; getEventsSince = MIGRATE to JSONL cursor; getRunTokenSummary = DERIVE-ON-READ from agent provider stores).

### src/observability/analysis/analyzer.ts:18,66,71,82 — upsertRunReviewMetrics, updateRunReviewJudge, getRunReview
- Caller chain: `chanakya analysis <run-id>` -> `analyzeRun(runId, opts)` (`analyzer.ts:58`) -> `upsertRunReviewMetrics(runId, JSON.stringify(metrics))`. With `--judge`: `updateRunReviewJudge(runId, judge.verdict, judge.score, judge.reasoning, judge.model)`. `readReview` (`:82`) calls `getRunReview(runId)` which is invoked from `runAnalysis` at `src/cli/commands/analysis.ts:44`.
- Live or vestigial: Live.
- Verdict: MIGRATE (write to `.chanakya/runs/<id>/review.json`). Consumer side mirrors the definition verdicts.

### src/observability/usage/providers/opencode.ts:96 — `new Database(...)`
- Caller chain: `chanakya usage` -> `runAggregator.aggregate()` -> `OpenCodeProvider.getSessions()` -> opens external opencode session DB read-only via `better-sqlite3`.
- Live or vestigial: Live; only path that reads opencode token attribution.
- Verdict: DELETE
- Notes: **Critical Path.** External dependency (third-party DB). To fully drop the `better-sqlite3` package, replace direct `better-sqlite3` open with a shell-out to the `sqlite3` CLI binary or a lightweight read-only parser. The opencode DB itself stays — Chanakya is a reader.

### src/cli/commands/status.ts:2 — listRuns/getRun/getRunTasks/getRunTokenSummary (consumer)
- Caller chain: `chanakya status [run-id]` -> `statusCommand(runId)` -> `getRun(runId)`, `getRunTasks(runId)`, `getRunTokenSummary(runId)`. Without args, calls `listRunsFromDb()`.
- Live or vestigial: Live for chanakya status; the `getRunTasks` panel is dead UI (table has 0 rows).
- Verdict: per-symbol (listRuns = DERIVE-ON-READ; getRun = MIGRATE; getRunTasks = DELETE; getRunTokenSummary = DERIVE-ON-READ).

### src/cli/commands/threads.ts:2,7 — getRunThreads
- Caller chain: `chanakya threads <run-id>` CLI subcommand -> `threadsCommand(runId)` -> `getRunThreads(runId)`.
- Live or vestigial: Live as a CLI-visible command.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `getRunThreads` definition. If thread plumbing is downgraded to DERIVE-ON-READ, this command derives from events JSONL.

### src/cli/commands/tokens.ts:2,14,20 — getRun, getRunTokenDetail
- Caller chain: `chanakya tokens <run-id>` CLI subcommand -> `tokensCommand(runId)` -> `getRun(runId)` for existence check, `getRunTokenDetail(runId)` for the per-task breakdown.
- Live or vestigial: Live as a CLI-visible command.
- Verdict: per-symbol (getRun = MIGRATE; getRunTokenDetail = DERIVE-ON-READ from agent provider stores).

### src/cli/commands/analysis.ts:14,59 — listRunReviews
- Caller chain: `chanakya analysis list [--last N]` -> `listAnalyses(opts)` -> `listRunReviews(limit)`.
- Live or vestigial: Live as a CLI-visible command.
- Verdict: DERIVE-ON-READ
- Notes: Iterate `.chanakya/runs/*/review.json` after migration.

### src/tools/claim-task.ts:1,10,23 — claimDagTask, getDagTaskById
- Caller chain: MCP `claim_task` tool -> `makeClaimTask(bus, graph)` -> `claimDagTask(taskId)` (atomic CAS on `status='ready'`); on failure `getDagTaskById(taskId)` to return reason.
- Live or vestigial: Live IF cross-process self-claim is used.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `claimDagTask` definition. The most important MCP-side wiring for atomic claim — if the migration has to preserve cross-process atomicity, this is the call site that must MIGRATE to a per-task `<taskId>.lock` file with `fs.rename` semantics.

### src/tools/register-task.ts:2,49,52,56 — insertDagTask, getThread, createThread
- Caller chain: MCP `register_task` tool -> `makeRegisterTask(bus, graph, runId)` -> `insertDagTask(...)` for SQLite mirror; if `ctx.session?.threadId` is set, invariant-check via `getThread`; then `createThread(taskId, runId, parentThreadId, spec.agent)`.
- Live or vestigial: Live for any agent that calls `register_task` (5 hits in events payload search).
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `insertDagTask` and `createThread`.

### src/tools/get-task-status.ts:1,7 — getDagTaskByName, getDagTaskById
- Caller chain: MCP `get_task_status` tool -> `makeGetTaskStatus(runId)` -> `getDagTaskByName(runId, nameOrId)` first, fall back to `getDagTaskById(nameOrId)`.
- Live or vestigial: Live for any agent that introspects task status.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Coupled with `getDagTaskById/Name`. Could be served from in-memory `TaskGraph` if the graph is reachable from the tool factory.

### src/tools/get-task-result.ts:1,7 — getDagTaskByName, getDagTaskById
- Caller chain: MCP `get_task_result` tool -> `makeGetTaskResult(runId)` -> same name-then-id lookup as `get_task_status`; only returns `diff/summary` when `status==='completed'`.
- Live or vestigial: Live.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Same as `get_task_status`.

### src/tools/get-run-graph.ts:1,6 — getDagTasksByRun
- Caller chain: MCP `get_run_graph` tool -> `makeGetRunGraph(runId)` -> `getDagTasksByRun(runId)`.
- Live or vestigial: Live for orchestrator hosts that need a cross-process graph snapshot.
- Verdict: INVESTIGATE-VESTIGIAL
- Notes: Same as definition. After resolution, can be served from `.chanakya/runs/<id>/dag.json` or from in-memory `TaskGraph.allNodes()`.

### src/tools/session-read.ts:2,15 — getThreadEvents
- Caller chain: MCP `session_read` tool -> `sessionRead({ sessionId: 'runId:taskId' })` -> parses `taskId` from the suffix -> `getThreadEvents(taskId)`.
- Live or vestigial: Live for any agent that wants to read another agent's session.
- Verdict: MIGRATE
- Notes: Reads the same data as the JSONL events file filtered by `threadId`; trivial to reroute.

### src/tools/report-tokens.ts:1,11 — insertTokenUsage
- Caller chain: MCP `report_tokens` tool -> `makeReportTokens(runId)` -> `insertTokenUsage(runId, null, 'harness', { input_tokens, output_tokens, cached_tokens })`. Used by sub-agents that self-report harness-level token consumption.
- Live or vestigial: Live for harness self-reporting.
- Verdict: DERIVE-ON-READ
- Notes: Same rationale as the definition — harness tokens are already recoverable from the agent's own store. The MCP tool can become a no-op that returns `{ ok: true }`, or can write to a per-run sidecar that providers consume.

---

## 3. Coverage check

`grep -E "^export (function|const)" src/memory/sqlite.ts` lists 31 export lines (30 functions + `CURRENT_SCHEMA_VERSION`). Each has a section above. Three (`createTask`, `updateTaskState`, `getRunEvents`) are explicitly marked vestigial with grep proof. Fifteen consumer call sites outside `src/memory/sqlite.ts` are enumerated with their CLI-rooted caller chains in section 2.

## 4. Open investigations

1. **DAG-task plumbing** (`insertDagTask`, `claimDagTask`, `updateDagTaskStatus`, `getDagTaskById/Name`, `getDagTasksByRun`, `countCompletedDagTasks`): does any production flow exercise `chanakya run --resume` after a crash? If not, the entire `dag_tasks` table is a SQLite-mirror sidecar that no consumer actually relies on (the in-memory `TaskGraph` is the working source of truth during a run). Probe: `git log --since='2 weeks ago' --grep='resume'` + grep CLI usage logs.
2. **Thread plumbing** (`createThread`, `updateThreadStatus`, `getThread`, `getRunThreads`, `getThreadEvents` partly): does anything other than the observer-server snapshot UI and the `register_task` invariant-check actually need persisted threads? In-memory `Map<threadId, parentThreadId>` covers the parent-attribution case; events JSONL filtered by `threadId` covers `getThreadEvents`. Probe: stub the writes, run a full smoke (`chanakya run "hi"` + `chanakya threads <runId>`), verify only cosmetic regressions.
3. **Cross-process atomic claim** (`claimDagTask`): is there a real flow with two sub-agent processes racing for the same `ready` node? Cheap probe: grep `claim_task` event payloads for `ok:false` outcomes; if none observed across a representative span, the atomic CAS is dead weight.
