# Event System

Chanakya's event system is the connective tissue between agent runs, the SQLite store, and live
observers. This document is the canonical reference for event types, payload shapes, storage
paths, and how to consume events reliably.

---

## Event envelope

Every event is wrapped in a common envelope. In JSONL and SQL this is the full row. On the bus
and SSE stream the envelope is the object emitted/streamed.

```typescript
interface SessionEvent {
  runId:          string   // Run identifier
  threadId:       string   // Thread/task identifier (equals taskId in current impl)
  taskId:         string   // Task identifier
  type:           string   // Event type (see catalogue below)
  payload:        unknown  // Event-type-specific data (see catalogue below)
  ts:             string   // ISO-8601 timestamp
  schema_version: number   // Payload schema version — see contract below
}
```

On the **bus** and **SSE** live path, the envelope additionally carries `id` (the SQL row id,
used as a cursor):

```typescript
interface BusEnvelope {
  id:             number   // SQL autoincrement row id — monotonically increasing
  taskId:         string
  threadId:       string
  payload:        unknown
  schema_version: number
}
```

`schema_version` and `id` are **envelope** fields, not nested inside `payload`. This matters
for consumers that want to check the version without parsing the payload.

---

## schema_version contract

| Version | Meaning |
|---------|---------|
| `1`     | Baseline — all events as of Phase 38 |

Rules:
- **Additive changes** (new optional fields inside `payload`) keep the same major version.
- **Breaking changes** (renamed fields, removed fields, reordered required fields) bump the version.
- `CURRENT_SCHEMA_VERSION` is exported from `src/memory/sqlite.ts` and is the single source
  of truth. It is currently `1`.

Consumers should check `schema_version` at the envelope level before parsing `payload`. If they
encounter a version higher than they understand, they should drop the event rather than parse it
incorrectly.

---

## Event type catalogue

All event types emitted by `Session.append` (directly or via `markComplete`/`markFailed`),
`run-coordinator.ts` (via `appendEvent`), and `orchestrator.ts` (via `appendEvent`).

### Agent lifecycle

#### `agent_started`

Emitted by `harness.ts` when an agent process is spawned.

```typescript
{
  agent:  string  // Agent name (e.g. "gemini", "claude")
  mcpUrl: string  // URL of the per-run MCP HTTP server
  ts:     string  // ISO-8601
}
```

#### `agent_stderr`

Zero or more lines from the agent process's stderr. Emitted by harness/adapter.

```typescript
{
  line: string  // Single line of stderr text
}
```

#### `run_complete`

Emitted when the agent process exits (all exit paths — success, failure, timeout).

```typescript
{
  status:    'success' | 'failure'
  exit_code: number | null   // null when process didn't emit an OS-level exit
  signal:    string | null   // e.g. "SIGTERM"; null if no signal
  ts:        string          // ISO-8601
}
```

---

### Tool execution

#### `tool_call`

Emitted by `mcp-server.ts` (HTTP) and `subagent-mcp-stdio.ts` (stdio) before executing a tool.

```typescript
{
  tool:  string   // Tool name (e.g. "read_file", "run_command")
  input: unknown  // Tool input arguments
  ts:    string   // ISO-8601
}
```

#### `tool_result`

Emitted after a tool completes (success or error).

```typescript
// Success
{
  tool:   string  // Tool name
  output: string  // Truncated to 500 chars
  ts:     string  // ISO-8601
}

// Error
{
  tool:  string  // Tool name
  error: string  // Error message
  ts:    string  // ISO-8601
}
```

---

### Task lifecycle

#### `task_complete`

Emitted by `Session.markComplete`. Signals the harness to stop polling.

```typescript
{
  taskId:  string  // Task identifier
  summary: string  // Human-readable completion summary
}
```

#### `task_failed`

Emitted by `Session.markFailed`.

```typescript
{
  reason: string  // Failure description
}
```

#### `task:registered`

Emitted by `run-coordinator.ts` and `register-task.ts` when a new subtask is registered in the
DAG. (Emitted via `bus.emitTask`, not `Session.append`.)

```typescript
{
  name: string  // Task name in the DAG
}
```

#### `subtask_complete`

Emitted by `run-coordinator.ts` when a dispatched subtask completes successfully.

```typescript
{
  taskId:  string
  name:    string
  summary: string | undefined
}
```

#### `subtask_failed`

Emitted by `run-coordinator.ts` when a dispatched subtask fails.

```typescript
{
  taskId:        string
  name:          string
  failureReason: string | undefined
}
```

---

### Run state transitions

#### `state:<state>`

Emitted by `orchestrator.ts` on every run state transition. `<state>` is one of the `RunState`
values: `queued`, `executing`, `reviewing`, `completed`, `failed`.

```typescript
{
  state: string  // The new state
}
```

#### `run:error`

Emitted by `orchestrator.ts` when an unhandled error occurs during a run.

```typescript
{
  error: string  // Error message
}
```

#### `run:resuming`

Emitted when the orchestrator resumes a previously interrupted run.

```typescript
{
  ts: string  // ISO-8601
}
```

#### `run:finished` / `run:failed`

Terminal bus events emitted by `RunBus`. When either fires, the SSE stream is closed.
These are bus-only — not written to SQL via `appendEvent`.

---

## Storage paths

Events flow through four paths simultaneously (for Session-emitted events):

```
Session.append(type, payload)
  │
  ├─► SQL: events table (canonical, queryable, durable)
  │     └─► getEventsSince(runId, sinceId) — cursor-based read
  │
  ├─► JSONL: .chanakya/events/<runId>.jsonl (projection, fast local read)
  │     └─► Session.events() — parses all lines
  │
  ├─► Bus: RunBus in-process EventEmitter (live, orchestrator process only)
  │     └─► bus.on(type, listener) — subscribe by type
  │     └─► bus.onAny(listener) — subscribe to all
  │
  └─► SSE: ObserverServer GET /events (live stream + replay)
        └─► ?since=<id> — replays SQL rows with id > sinceId, then switches to live
```

Events written directly via `appendEvent` (orchestrator.ts, run-coordinator.ts) go to SQL only —
they do not emit on the bus and are not in JSONL.

### SQL: `events` table

| Column         | Type    | Description                                      |
|----------------|---------|--------------------------------------------------|
| `id`           | INTEGER | Autoincrement. Monotonically increasing. Use as cursor. |
| `run_id`       | TEXT    | Run identifier (FK → runs.id)                    |
| `thread_id`    | TEXT    | Thread/task identifier (nullable)                |
| `type`         | TEXT    | Event type string                                |
| `payload`      | TEXT    | JSON-serialised payload                          |
| `ts`           | TEXT    | ISO-8601 timestamp                               |
| `schema_version` | INTEGER | Schema version (default 1)                     |

### JSONL: `.chanakya/events/<runId>.jsonl`

One JSON object per line. Shape = `SessionEvent` envelope (see above). Short-lived: one file per
run, not archived.

### Bus (in-process)

`RunBus` is an `EventEmitter` scoped to one run. Bus events do not persist — if a subscriber
joins after an event fires, it misses it. Use `?since=<id>` SSE replay to reconstruct history.

### SSE: `GET /events`

Server-sent events stream from `ObserverServer`. Each line is:

```
data: <JSON>\n\n
```

Live events:
```json
{ "event": "<type>", "args": [<BusEnvelope>] }
```

Replayed events (when `?since=<id>` is present):
```json
{ "event": "<type>", "args": [<BusEnvelope>], "replayed": true }
```

The `BusEnvelope` in replayed events is reconstructed from the SQL row and includes
`schema_version` from the `schema_version` column.

---

## Stable monotonic id and cursor API

Every SQL row has a monotonically increasing `id`. This id:

- Is the SQL `AUTOINCREMENT` value — never reused, always increasing within a run.
- Is included in bus emit envelopes as `id` (Session writes SQL before emitting on bus).
- Is the `?since=<id>` parameter for SSE replay.

### `getEventsSince(runId, sinceId?)`

```typescript
getEventsSince(runId: string, sinceId = 0): EventRow[]
```

Returns all events for `runId` with `id > sinceId`, ordered by id ascending. Cross-run isolation
is guaranteed by `run_id = ?`. `sinceId = 0` returns all events from the beginning.

---

## Consumer pinning and migration guide

### Pin by schema_version

```typescript
const envelope = JSON.parse(line) as SessionEvent
if (envelope.schema_version > MAX_VERSION_I_UNDERSTAND) {
  // Drop or log — do not attempt to parse unknown payload shape
  return
}
// Safe to parse payload as the known v1 shape
```

### Replay + live deduplication

When connecting to SSE with `?since=<lastSeenId>`:

1. Historical rows are replayed with `replayed: true`.
2. Live events buffered during replay are flushed with dedup: live events whose `id <=` the last
   replayed row id are dropped.
3. After replay, live events flow normally.

This means you never receive an event twice as long as you track `lastSeenId = max(envelope.id)`.

### Migration on version bump

When `schema_version` increments:

1. The new version is released with a migration guide in the release notes.
2. Old consumers continue to receive events with the previous version on existing installs until
   the install is upgraded (SQLite rows are immutable — old rows retain their `schema_version`).
3. The `CURRENT_SCHEMA_VERSION` constant in `src/memory/sqlite.ts` is the authoritative value.
