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
(`src/runtime/session.ts`). Events: `agent_started`, `agent_init_started`,
`agent_init_ok`, `agent_init_failed`, `tool_call`, `tool_result`,
`task_complete`, `task_failed`, `task_failed_max_turns`, `agent_error`,
`task:decision`, `usage`, `tool_call_timeout`. The dispatch loop in
`src/core/dispatch-one-task.ts` drives lifecycle off the adapter's
structured `AgentEvent` stream; sessions no longer require polling.

`Session.append()` writes SQL → JSONL → bus, in that order. The
`_complete` flag is cached on `task_complete` append so consumers do
not re-read JSONL on each check (audit fix F-09).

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

The harness lifecycle was absorbed into `dispatchOneTask`
(`src/core/dispatch-one-task.ts`) by the P41-r12 prune (PR #331,
commit `b218b21`). There is no longer a separate `harness.ts` module.

Per attempt (max 3, see `MAX_ATTEMPTS`):

1. **Sandbox** — fresh git worktree at
   `.chanakya/worktrees/<runId>-<taskId>[-aN]/`. The branch suffix `-aN`
   covers retries.
2. **Toolset** — `ToolRegistry.assembleWithCoordination` when bus + graph
   are present (CLI/MCP runs); `ToolRegistry.assemble` otherwise.
3. **Agent selection** — `selectAgent(...)` with accumulated
   `excludeAgents` from previous failed attempts.
4. **`task:decision` event** — written to SQL + JSONL with attempt,
   agent, model, effort, intentCategory, constraints, sandbox info.
5. **MCP server** — fresh `ChanakayMCPServer` (per-task HTTP) bound on
   port 0 and exposing the toolset.
6. **`agent_started`** — emitted with the resolved model so the usage
   rollup can attribute cost.
7. **Adapter loop** — `for await (const evt of adapter.start({...}))`
   over the SDK-tier `AgentAdapter`. Three timers run alongside:
   - **init timeout** (`CHANAKYA_AGENT_INIT_TIMEOUT_MS`, default 30s) —
     fires if `agent_init_ok` does not arrive.
   - **idle watchdog** (`CHANAKYA_AGENT_IDLE_TIMEOUT_MS`, default 120s) —
     starts after init, aborts on event silence.
   - **per-tool-call timer** (`CHANAKYA_TOOL_CALL_TIMEOUT_MS`, default
     60s) — keyed on `callId`, started on `tool_call`, cleared on the
     matching `tool_result`.
   Any timer firing calls `ac.abort()` and `adapter.cancel()`.
8. **External cancel** — `dispatchOneTask` accepts an optional
   `signal: AbortSignal`. When the signal aborts, it forwards to the
   local AbortController and invokes `adapter.cancel()` so SDK calls /
   subprocesses terminate promptly. The retry loop short-circuits when
   the signal is already aborted on attempt entry. This is the wiring
   `RunCoordinator.cancel()` uses (cancel v2).
9. **Termination** — on `done` the dispatch returns success, optionally
   running `sandbox.commitAll`/`push`/`createPR` per `publishMode`. On
   `error`, init failure, or any timeout, the dispatch records failure
   and the loop pivots to the next agent.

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
  COORD_E --> DISP[dispatchOneTask<br/>SDK-tier loop]
  COORD_I --> SPAWN
  SPAWN --> DISP
  DISP --> ADAPTER[AgentAdapter.start<br/>opencode / claude / codex / gemini / antigravity]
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

`token_usage` rows are written by:

- agent `report_tokens` MCP calls
- the dispatch loop, on every `usage` event from the adapter
  (`dispatch-one-task.ts` accumulates `{input, output, cached}` and
  flushes once per terminal via `insertTokenUsage`)

`chanakya tokens <run-id>` aggregates and displays these.

---

## Agent backends

The canonical agent surface is the SDK-tier `AgentAdapter`
(`src/agents/adapter.ts`). The earlier subprocess `CodingAgent` interface
and the `--adapter-tier=cli` path were removed in PR #331 — there is no
longer a CLI tier. SDK is the only path.

```typescript
interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  quota(): Promise<QuotaState>
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
}
```

`AgentEvent` is a discriminated union (`src/agents/adapter.ts:22-32`) —
`thought | agent_init_started | agent_init_ok | agent_init_failed |
tool_call | tool_result | message | usage | done | error`. The
discriminated union is what made the harness prune possible: the
dispatch loop can drive lifecycle decisions structurally instead of
scraping stdout.

| Adapter | File | Status |
|---|---|---|
| opencode | `src/agents/adapters/opencode.ts` | wired (local server, port 4096 by default) |
| claude-code | `src/agents/adapters/claude.ts` | wired (`@anthropic-ai/claude-agent-sdk`, OAuth from `~/.claude/`) |
| gemini | `src/agents/adapters/gemini.ts` | wired (`@google/gemini-cli-core`, ESM dynamic import) |
| codex | `src/agents/adapters/codex.ts` | wired — listed in `SDK_ONLY_ADAPTERS` (no catalog entry; dispatch bypasses `selectAgent` and uses `adapter.supportedModels()[0]` as default model) |
| antigravity | `src/agents/adapters/antigravity.ts` | wired (in-process module, flag-based cancel via `_cancelled`) |

`SDK_ONLY_ADAPTERS = ['codex']` is the documented escape hatch in
`src/agents/adapters/index.ts:19` for adapters without a catalog entry.

For adding a new backend, see
[`docs/adding-an-agent.md`](./adding-an-agent.md).

### Selection cascade

Source: `src/agents/select.ts`, `src/agents/scorers/registry.ts`.

- **Catalog** — `AGENT_CATALOG` in `src/agents/catalog.ts:31` (four
  built-in agents: gemini, claude-code, antigravity, opencode). `codex`
  reaches dispatch via `SDK_ONLY_ADAPTERS`.
- **Drop-in extensions** — `~/.chanakya/agents.d/*.json`, loaded and
  zod-validated against `DropInAgentSchema` in `src/agents/registry.ts`.
- **Seven scorers**, registered in `src/agents/scorers/registry.ts`:
  - hard filters (return `null` to drop a candidate via `HARD_FILTER_WEIGHT`):
    `availability`, `quota`, `constraints`
  - weighted `[0, 1]` scores blended in `scoreModel`:
    `effort`, `bench`, `priority`, `cost`
- **Decision cache** — `src/agents/decision-cache.ts`, 4h default TTL.
  Cache key hashes intent + effort + constraints + agent set + bench
  versions + `stateVersion`. `bumpStateVersion` is called inside
  `RunCoordinator._handleTaskComplete` (on success-with-diff) and
  `_handleTaskFailed`, so the next selection sees a fresh key. Atomic
  writes via `atomicWriteJson` cover decision-cache / quota /
  models-cache.

---

## Dispatch lifecycle

See **Dispatch loop** under [Core concepts](#core-concepts) above for the
end-to-end SDK-tier sequence. The implicit-complete and salvage cascades
described in earlier revisions of this document were CLI-tier-only and
were removed with the harness prune; SDK-tier dispatches rely on the
adapter's structured `done` / `error` events instead.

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

### Host-MCP surface (`chanakya serve --stdio`)

`ChanakayaStdioServer` (`src/runtime/chanakaya-stdio-server.ts`) is the
chanakya-as-MCP-server entrypoint, registered with a Claude Code or
similar harness via `chanakya install --harness=claude-code`. Tool
registration uses a `ToolRegistry` (`src/runtime/mcp-tools/registry.ts`)
so each handler can live in its own file.

**Wave 1 tools (pre-P42):**

- `start_run` — create coordination context; returns `runId`.
- `spawn_agent` — spawn one sub-agent; blocks until terminal; returns
  summary/diff/PR. Agent enum sources from
  `[...listAgents(), ...SDK_ONLY_ADAPTERS]` so drop-ins surface
  automatically (PR #367).
- `spawn_agents_parallel` — spawn N concurrent agents.
- `spawn_reviewer` — run a reviewer agent against a PR URL.
- `get_run_status` — task tree + states for a run.
- `get_thread_events` — events for one thread.

**Wave 2 tools (P42, all in `src/runtime/mcp-tools/`):**

- `dispatch` — single-task wrapper around `start_run + spawn_agent`,
  default `publishMode: 'pr'`. Returns `runId + summary + diff + PR
  url + cost + duration` in one round-trip.
- `tail` — cursor-based event stream over
  `~/.chanakya/events/<runId>.jsonl`. Sets
  `terminalReached: true` when any of `task_complete`,
  `task_failed`, `task_failed_max_turns`, `task_cancelled` is observed.
- `cancel` — aborts the active dispatch via per-task AbortController
  so `adapter.cancel()` fires and the SDK call / subprocess terminates;
  then marks targets `cancelled` in graph state. Cascades to dependents.
- `select` — pure scorer query; returns the `{agent, model, effort,
  intentCategory}` that `selectAgent` would pick. Side-effect-free.

### Subagent surface (Spec A)

Two Claude Code Agent-tool subagents wrap the host-MCP surface:

| Subagent | Pin | Lifecycle | Indicative cost |
|---|---|---|---|
| `chanakya` | `claude-sonnet-4-6` | wait+summarize | $0.05–0.20 / dispatch |
| `chanakya-fast` | `claude-haiku-4-5` | fire-forget | $0.005–0.02 / dispatch |

Both files live at `.claude/agents/`. They parse `[skill:] [model:]
[agent:] [effort:]` markers from the natural-language prompt, optionally
call `mcp__chanakya__select` to seed routing, then dispatch via
`mcp__chanakya__dispatch`. The deterministic scorer at
`src/agents/select.ts` is still callable directly via
`mcp__chanakya__dispatch + select` if zero-cost routing is required —
the Sonnet wrapper is a convenience tier.

`chanakya install --harness=claude-code` (`src/cli/commands/install.ts`)
writes the MCP server entry into `~/.claude.json` idempotently.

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
  persists to `run_reviews`, and optionally invokes an LLM judge
  (`judge.ts`). The judge uses Claude Haiku 4.5 by default
  (override via `CHANAKYA_JUDGE_MODEL`) and uses forced tool-use for
  structured output. SDK shape is verified in
  `tests/observability/analysis/judge.test.ts`.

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

- **F-02** `run_command` blocklist is decorative
  (`src/tools/run-command.ts`).
- **F-08** Phoenix tailer debounce never matches; partial spans re-export.
- **F-12** Sandbox cleanup leaks branch refs on partial failure.
- **F-13** Opencode token parser returns zeros
  (`src/runtime/token-parser.ts:96`).
- **F-16** `spawn_reviewer` parses JSON from a free-form `task_complete`
  summary; falls back to denied + raw summary.
- **F-19** MCP body limit (1 MB) is preventive-flagged.

### Closed since the audit

- **F-01** `Sandbox.create` and every other shell-callsite in
  `src/runtime/sandbox.ts` use `execFileSync` with argv arrays —
  baseBranch can no longer inject shell metacharacters.
- **F-03** Drop-in JSON validated against `DropInAgentSchema` zod schema
  (`src/agents/registry.ts:64`); malformed entries reject loudly.
- **F-04** Moot by deletion — there is no longer a `harness.ts` with
  unbounded stdout/stderr buffers. The dispatch loop consumes the
  adapter's `AgentEvent` stream incrementally.
- **F-05** Expert router file (`src/agents/router-expert.ts`) was
  deleted; the dead code path is gone.
- **F-06** `judge.ts` uses the correct Anthropic SDK shape —
  `cache_control` placed on the system content block (not top-level),
  no `output_config`, structured output via forced tool-use. Verified
  by `tests/observability/analysis/judge.test.ts`.
- **F-07** DAG re-spawn now passes `t.spec.agent ?? 'auto'` and
  `t.spec.model` (`run-coordinator.ts`).
- **F-09** `Session._complete` is cached on append; no JSONL re-read on
  poll.
- **F-10** `mcp-server.ts` uses `listen(0, ...)` directly; no port race.
- **F-11** Atomic-write via `atomicWriteJson` covers
  `decision-cache.ts`, `quota.ts`, `models-cache.ts`.
- **F-15** Drift canary counts distinct taskIds.
- **F-17** Agent `model` is `readonly` on the `AgentAdapter` interface.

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
