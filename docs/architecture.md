# Architecture

Chanakya orchestrates coding agents. This document is the canonical map of
the codebase: every major component, the choices behind it, and the known
gaps. It sits beside [`docs/events.md`](./events.md) (event catalogue and
storage paths) and [`docs/audits/2026-04-29-code-audit.md`](./audits/2026-04-29-code-audit.md)
(open security/correctness items). When a feature changes, update both this
doc and the audit.

---

## Core concepts

### Run

A **run** is one unit of work. You provide an intent (plain English).
Chanakya creates a run, transitions it through a state machine
(`src/core/state-machine.ts`, `src/types/state.ts:20`), and returns a
result.

```
queued → executing → reviewing? → completed | failed
```

`reviewing` fires only when `spawn_reviewer` is actually called. Every
state transition persists to SQLite and emits a `state:<state>` event.

### Task

A **task** is work assigned to one agent within a run. Tasks form a DAG
(`dag_tasks` table, `TaskGraph` in `src/runtime/task-graph.ts`). The CLI
surface registers a single root today; multi-task graphs come from
`register_task` calls inside an agent.

### Sandbox

A **sandbox** is a git worktree scoped to one task at
`.chanakya/worktrees/<run-id>-<task-id>[-aN]/`. The base branch is `main`
by default; `-aN` is appended on retry attempts to avoid branch collisions
(`src/core/dispatch-one-task.ts:107`). Diffs are captured via
`git diff <base>...HEAD`.

### Thread

A **thread** is a logical conversation/agent context recorded in the SQL
`threads` table (`src/memory/sqlite.ts:82-94`). Three kinds:

- `coordinator:<runId>` — one per run, created by `RunCoordinator` at
  start. Owns the run-level event log surface.
- task threads — one per task, `id = taskId`. The invariant
  `threadId === taskId` is set in `Session` (`src/runtime/session.ts:55-57`)
  and is what lets `RunBus.emitTask` write events with `thread_id = taskId`
  and lets projections key off `threadId` directly.
- ad-hoc subtask threads — created by the `register_task` MCP tool
  (`src/tools/register-task.ts`) when an agent fans out work.

`threads.parent_id` is the canonical parent link; payload `parentThreadId`
is the in-flight version (see [Gaps](#gaps--limitations) for the producer
gap).

### Session

A **session** is the in-memory wrapper around the event log for one task
(`src/runtime/session.ts:32`). Events: `agent_started`, `tool_call`,
`tool_result`, `task_complete`, `task_failed`, `agent_error`. The harness
polls `session.isComplete()` every 500ms (`POLL_MS` in `harness.ts:13`).

`Session.append()` writes SQL → JSONL → bus, in that order. The `bus`
parameter is **only** wired in the orchestrator process; sub-agent stdio
child processes (`subagent-mcp-stdio.ts`) write SQL+JSONL only and the
orchestrator picks completion up via `Session.events()` polling. The
`_complete` flag is cached on `task_complete` append so per-poll JSONL
re-reads are avoided (audit fix F-09).

### Coordinator

`RunCoordinator` (`src/coordinator/run-coordinator.ts:23`) is the per-run,
process-local owner of the bus, task graph, observer, and sandbox map.
Two entry points:

- `execute()` — CLI path. Registers a root task and blocks on
  `run:finished`.
- `initialize()` + `spawnTask()` — MCP path. Headless: no root task, no
  auto-emit of `run:finished`; lifecycle is managed by the host.

The `_headless` flag gates `_finishRun()` so the MCP server doesn't
auto-finalise after every `spawn_agent` (`run-coordinator.ts:30,398`).

### Harness

The **harness** (`src/runtime/harness.ts:63`) wraps the agent lifecycle:

1. `agent.bootstrap(sandboxRoot)` — writes GEMINI.md / CLAUDE.md / settings
   files into the sandbox.
2. Start per-task HTTP MCP server (`ChanakayMCPServer`).
3. Spawn the agent process with the intent prompt.
4. `_waitForSignal` polls `session.isComplete()` and watches for process
   exit, wall-clock timeout, and idle-watchdog firing.
5. On termination, parse tokens, attempt implicit-complete / salvage if the
   exit was unclean, and return a `WorkOutput`.

---

## Surfaces — CLI vs MCP

Both surfaces share `dispatchOneTask` (`src/core/dispatch-one-task.ts:90`).
The CLI surface adds the run-level state machine on top
(`src/core/orchestrator.ts`); the MCP surface goes coordinator-direct.

```mermaid
flowchart LR
  CLI[chanakya run<br/>cli/commands/run.ts] --> ORCH[orchestrator.ts<br/>state machine]
  ORCH --> COORD_E[RunCoordinator.execute]
  MCPHOST[MCP host agent] --> STDIO[ChanakayaStdioServer<br/>chanakaya-stdio-server.ts]
  STDIO -->|start_run| COORD_I[RunCoordinator.initialize]
  STDIO -->|spawn_agent| SPAWN[RunCoordinator.spawnTask]
  COORD_E --> DISP[dispatchOneTask]
  COORD_I --> SPAWN
  SPAWN --> DISP
  DISP --> HARN[Harness.run]
  HARN --> AGENT[CodingAgent.start<br/>gemini / claude / ag / opencode]
  HARN -.HTTP MCP.-> MCP[ChanakayMCPServer<br/>per-task tools]
  AGENT -.tool calls.-> MCP
```

Known asymmetry: MCP-initiated runs do not flow through `orchestrator.ts`,
so they emit no `state:executing` / `state:completed` events. This is by
design — the host agent owns the run-level lifecycle in that mode.

For the per-agent capability matrix, see
[`docs/harness.md`](./harness.md).

---

## RunBus & event flow

Source: `src/runtime/run-bus.ts`.

`RunBus` extends `EventEmitter` and is scoped to one `runId`. **In-process
only** — bus events do not cross to sub-agent stdio child processes.

- `emitTask(event, taskId, payload)` — writes to SQL **first** via
  `appendEvent`, then emits on the bus. Ordering matters: the SQL row id
  is the cursor used by SSE replay/dedup, and write-before-emit guarantees
  no live event is observed with an `id` smaller than what's in SQL.
- `onAny(listener)` — wildcard subscription. `ObserverServer` uses it to
  bridge bus → SSE.
- Bus event types: `task:registered`, `task:ready`, `task:running`,
  `task:decision`, `task:complete`, `task:failed`. Plus the terminal
  `run:finished` / `run:failed` emitted by `RunCoordinator._finishRun`
  (these are bus-only, not in SQL — see `docs/events.md`).
- `Session.append()` emits via `EventEmitter.emit` directly, **not**
  `emitTask`, so SQL is not double-written (`session.ts:95-104`).

Per-event flow:

```
Session.append(type, payload)
  ├─► appendEvent(...) ──► SQL events row (id = N)
  ├─► fs.appendFileSync ──► JSONL .chanakya/events/<runId>.jsonl
  └─► bus.emit(type, { id: N, taskId, threadId, payload, schema_version })
                          │
                          ├─► coordinator subscribers
                          │     (_handleTaskComplete / _handleTaskFailed)
                          └─► ObserverServer onAny → SSE GET /events
```

---

## Persistence model

Five stores fan out from each event; each is fed in a known order so
consumers can pick the one with the right durability/latency trade-off.

| # | Store | Durability | Use |
|---|-------|------------|-----|
| 1 | SQL `events` table | durable, queryable, monotonic `id` | canonical source |
| 2 | JSONL `.chanakya/events/<runId>.jsonl` | durable, append-only | fast local reads, cross-process completion bridge |
| 3 | `RunBus` | live only, in-process | coordinator handlers, observer |
| 4 | SSE `GET /events?since=<id>` | live + replay | external observers; replay-then-live with dedup at the boundary (`observer-server.ts:118`) |
| 5 | Phoenix OTel spans | async tail | external trace UI; built by `observability/phoenix/tailer.ts` |

### Tables

Schemas in `src/memory/sqlite.ts:50-141`. WAL mode is enabled.

| Table | Purpose |
|-------|---------|
| `runs` | id, state, intent, base_branch, timestamps |
| `tasks` | legacy task rows; superseded by `dag_tasks` |
| `events` | append-only event log; `id` = monotonic cursor |
| `threads` | coordinator + per-task threads; `parent_id` link |
| `dag_tasks` | DAG nodes: status, diff, summary, depends_on, selection_meta |
| `token_usage` | tokens per (run, task, source) |
| `run_reviews` | quality metrics + LLM-judge verdict (written by analyzer) |

`CURRENT_SCHEMA_VERSION = 1` (`src/memory/sqlite.ts:212`). The contract for
bumps lives in [`docs/events.md`](./events.md).

### Drift canary

`src/runtime/drift-canary.ts` runs after `_finishRun` and warns when the SQL
`dag_tasks.completed` count diverges from the count of distinct task IDs
with a `task_complete` JSONL line. Pure observability — never throws, never
blocks finalisation. Counts distinct taskIds (audit F-15 fix), so duplicate
completions no longer inflate the warning.

### Token tracking

`token_usage` rows are written by:

- agent `report_tokens` MCP calls
- harness post-exit parsers (best effort, never throws)

Per-agent parsers in `harness.ts:124`:

| Agent | Parser | Source |
|-------|--------|--------|
| gemini | `extractGeminiTokensFromResult` (primary, P41-r4) → `parseGeminiTokens` (fallback) | `RESULT.stats` from stream-json events; falls back to `~/.gemini/tmp/<runId>/chats/*.json` |
| claude | `parseClaudeTokens` | stdout `result` event |
| opencode | `parseOpencodeTokens` | stub — returns zeros (audit F-13) |
| antigravity | none | intentional, ag does not expose tokens |

`chanakya tokens <run-id>` aggregates and displays these.

---

## Agent backends

Each backend implements the `CodingAgent` interface (`src/agents/index.ts:3`):

```typescript
interface CodingAgent {
  name: string
  readonly model: string
  available(): Promise<boolean>
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
  isOneShot?(): boolean
  probeQuota?(): Promise<boolean>
}
```

For per-agent capabilities and install pointers, see
[`docs/harness.md`](./harness.md). For adding a new backend, see
[`docs/adding-an-agent.md`](./adding-an-agent.md).

### Adapter tier (P41, opt-in)

Starting with P41-r3, supported agents can be dispatched through an **in-process
adapter** instead of the subprocess CLI wrap. Adapters implement `AgentAdapter`
(`src/agents/adapter.ts`):

```typescript
interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  quota(): Promise<QuotaState>
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
}
```

`AgentEvent` is a discriminated union that surfaces structured telemetry — thoughts,
tool calls, tool results, usage, done, error — giving the harness full observability
without stdout scraping.

Pass `--adapter-tier=sdk` on the CLI (or set `adapterTier: 'sdk'` programmatically)
to route through an adapter instead of the subprocess path. The `cli` tier (subprocess
wrap) remains the default.

| Agent | Adapter | Status |
|-------|---------|--------|
| opencode | `OpencodeAgentAdapter` (`src/agents/adapters/opencode.ts`) | Phase 1 (P41-r3) |
| codex | `CodexAgentAdapter` | Phase 1 (next) |
| gemini | `GeminiAgentAdapter` | Phase 1 (P41-r2) ✓ — cli (P41-r4) + sdk (P41-r2) |
| antigravity | `AntigravityModuleAdapter` | Phase 2 |
| claude-code | `ClaudeSdkAdapter` | Phase 2 |

See [`docs/harness.md`](./harness.md#adapter-tier-p41--opt-in) and the
full implementation plan at
[`docs/p41-arch/03-opencode-adapter-plan.md`](./p41-arch/03-opencode-adapter-plan.md).

### Selection cascade

Source: `src/agents/select.ts`, `src/agents/scorers/registry.ts`.

- **Catalog** — `AGENT_CATALOG` in `src/agents/catalog.ts:31` (four
  built-in agents: gemini, claude-code, antigravity, opencode).
- **Drop-in extensions** — `~/.chanakya/agents.d/*.json`, loaded by
  `src/agents/registry.ts`. Currently unvalidated and contribute shell
  commands (audit F-03).
- **Seven scorers**, registered in `src/agents/scorers/registry.ts`:
  - hard filters (return `null` to drop a candidate via `HARD_FILTER_WEIGHT`):
    `availability`, `quota`, `constraints`
  - weighted `[0, 1]` scores blended in `scoreModel`:
    `effort`, `bench`, `priority`, `cost`
- **Decision cache** — `src/agents/decision-cache.ts`, 4h default TTL.
  Cache key hashes intent + effort + constraints + agent set + bench
  versions + `stateVersion`. `bumpStateVersion` is called inside
  `RunCoordinator._handleTaskComplete` (on success-with-diff) and
  `_handleTaskFailed`, so the next selection sees a fresh key.
- **Expert router** — currently dead in production. The `askExpert` path
  invokes CLI flags that don't exist, falls through to deterministic
  fallback silently (audit F-05).

---

## Dispatch lifecycle

Source: `src/core/dispatch-one-task.ts`. The per-task loop runs up to
`MAX_ATTEMPTS = 3` times before reporting failure:

1. **Sandbox per attempt** — fresh worktree at
   `.chanakya/worktrees/<runId>-<taskId>[-aN]/`. Branch suffix `-aN` for
   `attempt > 1` avoids collisions.
2. **Toolset assembly** — `ToolRegistry.assembleWithCoordination` when bus
   + graph are present (CLI/MCP runs); `ToolRegistry.assemble` otherwise
   (test harnesses). The coordination toolset adds `register_task`,
   `claim_task`, `task_failed`, `get_task_status`, `get_task_result`,
   `get_run_graph`, `session_read`, `report_tokens`
   (`src/runtime/tool-registry.ts:117`).
3. **Agent selection** — `selectAgent` is called with `excludeAgents`
   accumulated from previous failed attempts.
4. **`task:decision` event** — emitted with attempt number, agent, model,
   effort, intentCategory, constraints. Source of truth for
   `chanakya decisions`.
5. **Harness run** — both timeouts in play:
   - wall-clock `CHANAKYA_AGENT_TIMEOUT_MS` (default 600s)
   - idle watchdog `CHANAKYA_AGENT_IDLE_TIMEOUT_MS` (default 120s; fires
     when no `tool_call` events for the threshold)
6. **Termination resolution** in `Harness._waitForSignal`:
   - `complete` — agent called `task_complete` → success.
   - `process_exit` — for one-shot agents (antigravity), success if stdout
     is non-empty or any `tool_call` event was seen; otherwise probe
     `probeQuota()` and emit `quota_exhausted` or generic failure.
   - `timeout` / `idle_timeout` — fall through to implicit-complete.
7. **Implicit complete** (`Harness._detectImplicitComplete`) — looks for a
   GitHub PR URL in stdout or commits beyond base. On hit, emits a
   synthetic `task_complete` with `source: 'implicit'`.
8. **Salvage cascade** (`_trySalvage`) — if the agent failed but the
   sandbox has commits or uncommitted changes, commit + push + PR them
   with a `[salvaged from <agent>]` prefix and emit `task_complete` with
   `source: 'salvaged'`.
9. **Otherwise** — record failure, exclude this agent, loop.

Both implicit and salvaged completions write `task_complete` events with a
`source` field so postmortems can filter on them.

---

## MCP toolset

Each agent run gets a fresh HTTP MCP server (random port, bound via
`listen(0, ...)` — no race window after audit F-10 fix). Tools are
sandboxed to `sandbox.root` — agents cannot reach outside their worktree.

```
agent → HTTP POST /mcp → ChanakayMCPServer
  → session.append('tool_call')
  → toolset.execute(name, args)
  → session.append('tool_result')
  → return result
```

Core tools (`tool-registry.ts:22`): `read_file`, `write_file`, `run_command`,
`git_diff`, `graphify_query`, `task_complete`. Coordination tools (added
when bus + graph are present): `register_task`, `claim_task`, `task_failed`,
`get_task_status`, `get_task_result`, `get_run_graph`, `session_read`,
`report_tokens`.

For the host-MCP surface (chanakya-as-server, called by another agent), see
`ChanakayaStdioServer` in `src/runtime/chanakaya-stdio-server.ts`. It
exposes `start_run`, `spawn_agent`, `spawn_agents_parallel`,
`spawn_reviewer`, `get_run_status`, `get_thread_events`.

---

## Projections layer

Source: `src/runtime/projections/`. Four pure functions over
`ProjectionEvent[]` (`projections/types.ts:28`):

- `threadTree` — parent/child thread spawn tree (`thread-tree.ts`).
- `spanTree` — start/end pairs for each task and tool call; consumed by
  Phoenix to build OpenInference spans.
- `tokenRollup` — sums tokens by source from `tool_result` and
  `report_tokens` events.
- `stateTimeline` — chronological list of `state:*` transitions.

Pattern: caller fetches via `getEventsSince(runId)` →
`toProjectionEvents()` → projection. Projections never read SQL or JSONL
directly. This is what makes them reusable in CLI commands
(`chanakya threads`, `chanakya tokens`, `chanakya status`) and in
`observability/phoenix/eventToSpan.ts`.

---

## Observability adapters

Two consumers of the event log live alongside the runtime:

- **Phoenix tailer** (`src/observability/phoenix/`) — watches
  `.chanakya/events/*.jsonl`, builds OpenInference spans via
  `eventToSpan.buildRunSpan`, ships them to OTLP HTTP. Started by
  `chanakya observe`. Audit F-08 open: debounce keys on `${file}:${mtime}`
  and re-exports partial spans on every JSONL append.
- **Analyzer** (`src/observability/analysis/analyzer.ts`) — reads JSONL,
  computes deterministic quality metrics (also from `eventToSpan`),
  persists to `run_reviews`, and optionally invokes an LLM judge.
  Audit F-06 open: `judge.ts` calls non-existent SDK params
  (`cache_control`, `output_config`), so `chanakya analysis --judge`
  throws.

---

## Parallelism

`chanakya run-parallel` uses `Promise.allSettled` — one
`RunCoordinator.execute()` per intent, all running concurrently. Each gets
an independent sandbox, MCP server, and SQLite run record.

Inside a single run, the `TaskGraph` + `RunBus` machinery supports fan-out:
when `task:ready` fires, the coordinator dispatches the node. The CLI
surface only registers a single root today
(`run-coordinator.ts:201-217`); the MCP path's `spawn_agents_parallel`
(`chanakaya-stdio-server.ts:113`) demonstrates the N-task graph end-to-end.
In-agent fan-out comes via the `register_task` tool.

---

## Gaps & limitations

Tracked in [`docs/audits/2026-04-29-code-audit.md`](./audits/2026-04-29-code-audit.md).
Update both files together when an audit item is closed.

### Open security/correctness items

- **F-01** Shell injection in `Sandbox.create` baseBranch
  (`src/runtime/sandbox.ts:19`).
- **F-02** `run_command` blocklist is decorative
  (`src/tools/run-command.ts`).
- **F-03** `agents.d/*.json` drop-ins unvalidated, contribute exec strings.
- **F-04** Stderr/stdout buffers — RollingBuffer caps, but the harness
  still buffers the full final-line tail (`harness.ts:28`).
- **F-05** Expert router calls non-existent CLI flags — feature is dead.
- **F-06** `judge.ts` Anthropic SDK params are wrong.
- **F-08** Phoenix tailer debounce never matches; partial spans re-export.
- **F-11** Atomic-write missing for `decision-cache`/`quota`/`models-cache`.
- **F-12** Sandbox cleanup leaks branch refs on partial failure.
- **F-13** Opencode token parser returns zeros.
- **F-16** `spawn_reviewer` parses JSON from a free-form `task_complete`
  summary; falls back to denied + raw summary.
- **F-19** MCP body limit (1 MB) is preventive-flagged.

### Closed since the audit

- **F-07** DAG re-spawn now passes `t.spec.agent ?? 'auto'` and
  `t.spec.model` (`run-coordinator.ts:392`).
- **F-09** `Session._complete` is cached on append; no JSONL re-read on
  poll (`session.ts:89-92`).
- **F-10** `mcp-server.ts` uses `listen(0, ...)` directly; no port race.
- **F-15** Drift canary counts distinct taskIds.
- **F-17** `CodingAgent.model` is now `readonly` on the interface.

### Producer/coverage gaps

- **Multi-task DAG from CLI** — coordinator can fan out, but the only
  producer of multi-task graphs today is `register_task` from inside an
  agent. CLI does not yet decompose intents.
- **Thread tree producer** — `parentThreadId` is not emitted in
  `task:registered` payloads, so `threadTree` collapses to roots-only. SQL
  `threads.parent_id` is the canonical link until producers are updated.
- **Cross-process bus** — bus events do not cross to sub-agent stdio child
  processes; the orchestrator picks them up via `Session.events()` JSONL
  polling. Replace with SSE consumption from the child if polling cost
  matters.
