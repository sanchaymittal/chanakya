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
`tool_result`, `task_complete`, `task_failed`, `agent_error`.

`Session.append()` writes SQL → JSONL → bus, in that order. The `bus`
parameter is **only** wired in the orchestrator process; sub-agent stdio
child processes (`subagent-mcp-stdio.ts`) write SQL+JSONL only. In the
SDK tier, `session.isComplete()` is not polled — the `for await` loop in
`dispatch-one-task.ts` terminates when the adapter's `AgentEvent` stream
ends (on `done` or `error`). The `_complete` flag is cached on
`task_complete` append so the completion check is O(1) (`session.ts:89-92`,
audit fix F-09).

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

### Dispatch loop

The per-task lifecycle lives in `src/core/dispatch-one-task.ts` (~672 LOC).
It runs up to `MAX_ATTEMPTS = 3` times before reporting failure. Each attempt:

1. Creates a fresh `Sandbox` worktree (branch suffix `-aN` on retries).
2. Assembles the toolset and starts a `ChanakayMCPServer` on a random port.
3. Calls `selectAgent` (with accumulated `excludeAgents` from prior attempts);
   `SDK_ONLY_ADAPTERS` bypass `selectAgent` and construct the agent record
   directly.
4. Emits a `task:decision` event.
5. Calls `adapter.start({intent, model, sandboxRoot, mcpServerUrl, signal})`
   and iterates the returned `AsyncIterable<AgentEvent>`. Three timers run
   concurrently:
   - **init timeout** — `CHANAKYA_AGENT_INIT_TIMEOUT_MS` (default 30 s); fires
     `adapter.cancel()` + `agent_init_failed` if `agent_init_ok` not received.
   - **idle watchdog** — `CHANAKYA_AGENT_IDLE_TIMEOUT_MS` (default 120 s);
     silence-based; resets `lastActivity` on every event; calls
     `adapter.cancel()` on trigger.
   - **tool-call timeout** — `CHANAKYA_TOOL_CALL_TIMEOUT_MS` (default 60 s);
     per-call timer keyed by `callId`; emits `tool_call_timeout` + aborts if
     `tool_result` does not arrive within the window.
6. On `done` event: `session.markComplete(summary)`, then optionally commit +
   push + `createPR`. On `error` or timeout: record failure, exclude agent,
   loop. No implicit-complete or salvage cascade — termination signals come
   from the adapter's `AgentEvent` stream directly.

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
  DISP --> ADAPTER[adapter.start<br/>AsyncIterable AgentEvent]
  DISP -.HTTP MCP.-> MCP[ChanakayMCPServer<br/>per-task tools]
  ADAPTER -.tool calls.-> MCP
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

`token_usage` rows are written by two paths:

- **Adapter `usage` events** — accumulated in the `for await` loop and
  persisted via `insertTokenUsage` in `dispatch-one-task.ts:540` (the loop's
  `finally` block). Source of truth for SDK-tier runs.
- **`report_tokens` MCP tool calls** — agents may also emit token counts
  directly via the coordination toolset during execution.

Per-agent notes (`src/runtime/token-parser.ts`):

| Agent | Notes |
|-------|-------|
| gemini | Tokens via `usage` event from `@google/gemini-cli-core` |
| claude-code | Tokens via `usage` event from `@anthropic-ai/claude-agent-sdk` |
| opencode | `parseOpencodeTokens` (`token-parser.ts:96`) returns zeros (audit F-13) |
| antigravity | No token exposure — intentional |

`chanakya tokens <run-id>` aggregates and displays these.

---

## Agent backends

Each backend implements the `AgentAdapter` interface (`src/agents/adapter.ts:75`):

```typescript
interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  quota(): Promise<QuotaState>
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
}
```

`AgentEvent` is a discriminated union covering `agent_init_started`,
`agent_init_ok`, `agent_init_failed`, `tool_call`, `tool_result`, `usage`,
`done`, and `error` — structured telemetry without stdout scraping.

For per-agent capabilities and install pointers, see
[`docs/harness.md`](./harness.md). For adding a new backend, see
[`docs/adding-an-agent.md`](./adding-an-agent.md).

### Adapter tier (canonical)

All agents dispatch through an **in-process SDK adapter** — the subprocess
CLI wrap (cli tier) was removed in P41-r12 (PR #331). All five adapters are
wired and shipping in HEAD under `src/agents/adapters/`:

| Agent | Adapter file | LOC | Notes |
|-------|-------------|-----|-------|
| opencode | `opencode.ts` | 247 | JSON-RPC client to `opencode serve` |
| claude-code | `claude.ts` | 229 | `@anthropic-ai/claude-agent-sdk`, OAuth auth |
| antigravity | `antigravity.ts` | 227 | |
| gemini | `gemini.ts` | 224 | `@google/gemini-cli-core`, ESM dynamic import |
| codex | `codex.ts` | 186 | `SDK_ONLY_ADAPTERS = ['codex']` — no catalog entry; `selectAgent` is bypassed; no retry fallback |

Adapter registry: `src/agents/adapters/index.ts`. `getAdapter(name, options)`
is the factory; `SDK_ONLY_ADAPTERS` is the constant controlling the
`selectAgent`-bypass path in `dispatch-one-task.ts`.

See [`docs/harness.md`](./harness.md) for per-agent capability notes.

### Selection cascade

Source: `src/agents/select.ts`, `src/agents/scorers/registry.ts`.

- **Catalog** — `AGENT_CATALOG` in `src/agents/catalog.ts:31` (four
  built-in agents: gemini, claude-code, antigravity, opencode).
- **Drop-in extensions** — `~/.chanakya/agents.d/*.json`, loaded by
  `src/agents/registry.ts`. Validated by `DropInAgentSchema` (Zod) at
  `src/agents/registry.ts:64` (audit F-03 closed).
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
5. **Adapter start** — `adapter.start({intent, model, sandboxRoot, mcpServerUrl, signal})`
   returns an `AsyncIterable<AgentEvent>`. Three timers govern the run:
   - **init timeout** — `CHANAKYA_AGENT_INIT_TIMEOUT_MS` (default 30 s); fires if
     `agent_init_ok` is not received; emits `agent_init_failed` + calls
     `adapter.cancel()`.
   - **idle watchdog** — `CHANAKYA_AGENT_IDLE_TIMEOUT_MS` (default 120 s);
     silence-based; resets `lastActivity` on every event; calls
     `adapter.cancel()` when the threshold fires.
   - **tool-call timeout** — `CHANAKYA_TOOL_CALL_TIMEOUT_MS` (default 60 s);
     per-call timer keyed by `callId`; emits `tool_call_timeout` + aborts if
     `tool_result` does not arrive within the window.
6. **Termination** — `done` event sets `hasDone = true`; `error` event sets
   `failureMsg`. On `hasDone && !failureMsg`: call `session.markComplete(summary)`,
   then either return (no-PR mode) or commit + push + `createPR`. No
   implicit-complete or salvage cascade — termination signals come from the
   adapter's `AgentEvent` stream directly.
7. **Otherwise** — record failure, exclude this agent, loop.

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
exposes six pre-existing tools (`start_run`, `spawn_agent`,
`spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`,
`get_thread_events`) plus four P42 additions (`src/runtime/mcp-tools/`):

- **`dispatch`** — one-call wrapper: creates a run, spawns a single task,
  returns the terminal result (`status`, `prUrl`, `diff`, `summary`). Default
  `publishMode: 'pr'`. Equivalent to `start_run + spawn_agent` for single-task
  cases; use `spawn_agent` directly for multi-task DAGs.
- **`tail`** — cursor-based event stream over
  `~/.chanakya/events/<runId>.jsonl`. Returns events strictly after `since`
  (event id), up to `limit` (default 100, max 1000). `terminalReached: true`
  when any `task_complete | task_failed | task_failed_max_turns |
  task_cancelled` event appears in the file.
- **`cancel`** — v1: marks tasks `cancelled` in graph state and records a
  reason. **Does not SIGTERM worker subprocesses** — `workerPid` is not yet
  tracked on `TaskNode`, so workers continue until they exit on their own. v2
  will add adapter-level kill.
- **`select`** — pure scorer query, side-effect-free. Returns
  `{agent, model, effort, intentCategory}` that `selectAgent` would choose.
  The `spawn_agent` enum was widened (P42) to source from
  `[...listAgents(), ...SDK_ONLY_ADAPTERS]`, adding `opencode` and `codex`.

---

## Subagent surface (Spec A)

Chanakya ships two Claude Code agent definitions installed by
`chanakya install --harness=claude-code` (`src/cli/commands/install.ts`).
They live in `.claude/agents/` and are registered as `subagent_type` values
in Claude Code:

- **`chanakya`** (`.claude/agents/chanakya.md`, `claude-sonnet-4-6`) —
  wait-and-summarize dispatcher. Parses `[skill:]`, `[model:]`, `[agent:]`,
  `[effort:]` markers from the prompt, calls `mcp__chanakya__select` when
  agent + model are unset, dispatches via `mcp__chanakya__dispatch`, then
  tail-loops (`mcp__chanakya__tail`) for progress and returns a structured
  summary (`runId`, `prUrl`, `costUsd`, CI status). Cost: ~$0.05–0.20 per
  dispatch (Sonnet wrapper inference + worker cost).
- **`chanakya-fast`** (`.claude/agents/chanakya-fast.md`, `claude-haiku-4-5`)
  — fire-and-forget variant. Dispatches immediately and returns
  `{runId, taskId, status, prUrl, summary}` without a tail-loop. Cost:
  ~$0.005–0.02 per dispatch. Suitable for high-volume / cron patterns.

Both agents call `mcp__chanakya__dispatch` (or `spawn_agent` for multi-task
DAGs) and do **not** invoke `chanakya run` on the CLI subprocess path.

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

- **F-02** `run_command` has no blocklist (`src/tools/run-command.ts`).
  Real isolation requires a proper sandbox (firejail / bwrap / container).
- **F-06** `judge.ts` Anthropic SDK params are wrong (`cache_control:
  { type: 'ephemeral' }` at `src/observability/analysis/judge.ts:93`).
- **F-08** Phoenix tailer debounce never matches; partial spans re-export.
- **F-12** Sandbox cleanup leaks branch refs on partial failure.
- **F-13** Opencode token parser returns zeros (`src/runtime/token-parser.ts:96`).
- **F-16** `spawn_reviewer` parses JSON from a free-form `task_complete`
  summary; falls back to denied + raw summary.
- **F-19** MCP body limit (1 MB) is preventive-flagged.

### Closed since the audit

- **F-01** Shell injection in `Sandbox.create` — closed. `src/runtime/sandbox.ts`
  uses `execFileSync` throughout (lines 19, 29, 31, 34, 43, 44, 54, 67, 83);
  no shell interpolation.
- **F-03** `agents.d/*.json` drop-ins unvalidated — closed. Zod
  `DropInAgentSchema` at `src/agents/registry.ts:64` validates all drop-in
  JSON before use.
- **F-04** Harness stdout/stderr buffers — moot by deletion. `harness.ts` was
  removed in P41-r12 (PR #331). The SDK-tier `dispatch-one-task.ts` processes
  structured `AgentEvent` objects; no stdout buffering exists in the new path.
- **F-05** Expert router dead code — closed by deletion. `src/agents/router-expert.ts`
  was deleted; `askExpert` path no longer exists.
- **F-07** DAG re-spawn now passes `t.spec.agent ?? 'auto'` and
  `t.spec.model` (`run-coordinator.ts:392`).
- **F-09** `Session._complete` is cached on append; no JSONL re-read on
  poll (`session.ts:89-92`).
- **F-10** `mcp-server.ts` uses `listen(0, ...)` directly; no port race.
- **F-11** Atomic-write missing — closed. `atomicWriteJson` is used in
  `src/agents/decision-cache.ts`, `src/agents/quota.ts`, and
  `src/agents/models-cache.ts`.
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
