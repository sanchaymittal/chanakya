# Phase 40: SQLite Removal Scope (fs-first migration)

This document enumerates every SQLite call site in the Chanakya repository to scope a full filesystem-first migration, removing all SQLite dependencies and hybrid storage patterns.

## src/memory/sqlite.ts:10 — getDb
- Caller chain: Every function in `src/memory/sqlite.ts` calls `getDb()` to lazily initialize the `better-sqlite3` Database instance.
- Live or vestigial: Live. Core DB initialization.
- Verdict: DELETE
- Notes: Remove entire file after migration; DB path refs (`CHANAKYA_DB_PATH`) to be repurposed for `.chanakya/` root.

## src/memory/sqlite.ts:52 — initSchema
- Caller chain: `getDb` -> `initSchema`
- Live or vestigial: Live. Defines current table structures (`runs`, `tasks`, `events`, `threads`, `dag_tasks`, `token_usage`, `run_reviews`).
- Verdict: DELETE
- Notes: Schema logic will be replaced by JSONL structural definitions and TypeScript interfaces.

## src/memory/sqlite.ts:166 — createRun
- Caller chain: `src/core/orchestrator.ts:run`
- Live or vestigial: Live. Every new run inserts a row here.
- Verdict: MIGRATE
- Notes: Store run metadata in `.chanakya/runs/<id>/run.json` or `.chanakya/runs.jsonl`.

## src/memory/sqlite.ts:173 — updateRunState
- Caller chain: `src/core/orchestrator.ts:run`, `src/core/orchestrator.ts:resume`
- Live or vestigial: Live. Tracks state transitions (queued -> executing -> completed).
- Verdict: MIGRATE
- Notes: State updates must be atomic in JSONL or run-specific metadata file.

## src/memory/sqlite.ts:179 — getRun
- Caller chain: `src/core/orchestrator.ts:resume`, `src/cli/commands/status.ts`, `src/coordinator/run-coordinator.ts`
- Live or vestigial: Live. Used to verify run existence and current state.
- Verdict: MIGRATE
- Notes: Read from run-specific metadata file.

## src/memory/sqlite.ts:182 — listRuns
- Caller chain: `src/cli/commands/status.ts`, `src/observability/usage/run-aggregator.ts`
- Live or vestigial: Live. Displays history of runs.
- Verdict: DERIVE-ON-READ
- Notes: Scan `.chanakya/runs/` directory or read central `runs.jsonl` index.

## src/memory/sqlite.ts:217 — appendEvent
- Caller chain: `src/runtime/run-bus.ts`, `src/core/orchestrator.ts`, `src/agents/select.ts`, `src/coordinator/run-coordinator.ts`
- Live or vestigial: Live. Core event stream. Note: Currently hybrid with `src/memory/mempalace.ts:emit`.
- Verdict: DELETE
- Notes: Replace entirely with `mempalace.emit` (JSONL). The `RunBus` logic must shift to pure FS writes.

## src/memory/sqlite.ts:208 — getEventsSince
- Caller chain: `src/observability/usage/run-aggregator.ts`
- Live or vestigial: Live. Used for token attribution and usage rollups.
- Verdict: MIGRATE
- Notes: JSONL sequential read with cursor (line offset).

## src/memory/sqlite.ts:268 — insertTokenUsage
- Caller chain: `src/core/dispatch-one-task.ts` (indirectly via token resolvers)
- Live or vestigial: Live. Stores per-agent token counts.
- Verdict: MIGRATE
- Notes: Append to `.chanakya/runs/<id>/tokens.jsonl` or derive from events stream.

## src/memory/sqlite.ts:279 — getRunTokenSummary
- Caller chain: `src/cli/commands/status.ts`, `src/observability/usage/run-aggregator.ts`
- Live or vestigial: Live. Shows run costs.
- Verdict: DERIVE-ON-READ
- Notes: Sum token counts from events or tokens JSONL file.

## src/memory/sqlite.ts:312 — insertDagTask
- Caller chain: `src/coordinator/run-coordinator.ts`
- Live or vestigial: Live. Persists DAG task nodes (V2 orchestrator).
- Verdict: MIGRATE
- Notes: Write to `.chanakya/runs/<id>/dag.json`.

## src/memory/sqlite.ts:432 — claimDagTask
- Caller chain: `src/core/dispatch-one-task.ts` (via `TaskGraph`)
- Live or vestigial: Live. Ensures atomic task claiming in parallel runs.
- Verdict: MIGRATE
- Notes: Requires FS atomicity (e.g., `fs.rename` of a lock file or CAS-like write).

## src/memory/sqlite.ts:464 — upsertRunReviewMetrics
- Caller chain: `src/observability/analysis/analyzer.ts`
- Live or vestigial: Live. Stores judge metrics.
- Verdict: MIGRATE
- Notes: Write to `.chanakya/runs/<id>/review.json`.

## src/runtime/run-bus.ts:49 — emitTask (appendEvent call)
- Caller chain: `RunBus.emitTask` -> `appendEvent`
- Live or vestigial: Live. Persists task lifecycle events.
- Verdict: DELETE
- Notes: Shift to `mempalace.emit` only.

## src/agents/select.ts:155 — appendEvent (task:decision)
- Caller chain: `selectModel` -> `appendEvent`
- Live or vestigial: Live. Logs model selection logic.
- Verdict: DELETE
- Notes: Shift to `mempalace.emit`.

## src/observability/usage/providers/opencode.ts:96 — new Database
- Caller chain: `OpenCodeProvider.getSessions`
- Live or vestigial: Live. Reads external OpenCode session DB for token attribution.
- Verdict: DELETE
- Notes: **Critical Path.** External dependency. Must replace direct `better-sqlite3` call with a shell-out to `sqlite3` CLI or a lightweight read-only parser to fully drop the `better-sqlite3` dependency.

## src/agents/claude-agent.ts:49 — CHANAKYA_DB_PATH ref
- Caller chain: Subprocess environment setup for Claude agent.
- Live or vestigial: Live. Passes DB path to sub-agents.
- Verdict: DELETE
- Notes: Sub-agents must be updated to expect FS-first structure instead of a single DB file.

## src/memory/sqlite.ts:215 — createThread
- Caller chain: `RunCoordinator`
- Live or vestigial: Live. Tracks agent session threads.
- Verdict: MIGRATE
- Notes: Threads are logical groupings of events; can be derived or stored in `threads.json`.

## src/memory/sqlite.ts:227 — getThread
- Caller chain: `RunCoordinator`
- Live or vestigial: Live. Resuming threads.
- Verdict: MIGRATE
- Notes: Read from thread-specific JSON or filter events by `thread_id`.
