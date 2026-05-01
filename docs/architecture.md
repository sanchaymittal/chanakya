# Architecture

Chanakya orchestrates coding agents. This document explains the internals.

---

## Core concepts

### Run

A **run** is one unit of work. You provide an intent (plain English). Chanakya creates a run, transitions it through a state machine, and returns a result.

```
queued → executing → reviewing? → completed | failed
```

`reviewing` fires only when `spawn_reviewer` is actually called. Every state transition persists to SQLite and fires on the RunBus.

### Task

A **task** is work assigned to one agent within a run. The current default is a single root task per run. Task relationships form a DAG (`dag_tasks` table), so future parallel decomposition builds on this naturally.

### Sandbox

A **sandbox** is a git worktree scoped to one task. Agent reads/writes happen inside `/.chanakya/worktrees/<run-id>-<task-id>/`. The base branch is `main` by default. After the run, diffs are captured via `git diff <base>...HEAD`.

### Harness

The **harness** wraps the agent lifecycle:

1. Call `agent.bootstrap(sandboxRoot)` — writes GEMINI.md / CLAUDE.md, validates MemPalace config
2. Start per-task HTTP MCP server
3. Spawn agent process with intent prompt
4. Poll `session.isComplete()` every 500ms (or `agent.wait()` if available)
5. On completion, collect diff + summary from session

### Session

A **session** is an in-memory event log for one agent invocation. Events: `agent_started`, `tool_call`, `tool_result`, `agent_complete`, `agent_error`. Session is polled by the harness to detect `task_complete`.

---

## Component map

```
CLI (commander)                       MCP host-server (stdio)
  │ chanakya run                        │ chanakya serve --stdio
  ▼                                     ▼
Orchestrator (core/orchestrator.ts)   ChanakayaStdioServer
  └─► RunCoordinator ◄────── shared layer ──────────┘
        ├─► Sandbox.create()           — git worktree
        ├─► ObserverServer.start()     — HTTP status /state
        ├─► RunBus                     — event pub/sub
        ├─► TaskGraph                  — DAG of tasks
        └─► Harness.run(agent, toolset, session, sandbox)
              ├─► agent.bootstrap()
              ├─► ChanakayMCPServer.start()  — HTTP MCP on random port
              ├─► agent.start(...)           — spawns process
              └─► poll session.isComplete()
```

Both surfaces share the same `RunCoordinator`. The CLI path calls `RunCoordinator.execute()` which registers a root task, runs it, and blocks until complete. The MCP path calls `RunCoordinator.initialize()` (headless mode: bus/graph/observer set up without a root task) and then `RunCoordinator.spawnTask()` for each `spawn_agent` call — each MCP-spawned task is registered in the coordinator's `TaskGraph`, dispatched through `dispatchOneTask`, and tracked on the `RunBus`. `get_run_status` reads directly from the coordinator's graph. The coordinator owns fan-out, event ordering, and observer — no state is duplicated in `ChanakayaStdioServer`.

---

## Data layer

SQLite at `.chanakya/db/chanakya.db`. Five tables:

| Table | Purpose |
|-------|---------|
| `runs` | One row per run — id, state, intent, timestamps |
| `tasks` | Legacy task rows (role, cost_tokens) |
| `events` | Append-only event log per run |
| `dag_tasks` | DAG task nodes with status, diff, summary, depends_on |
| `token_usage` | Token rows per (run, task, source) |

WAL mode enabled for concurrent read/write safety.

---

## Agent backends

Both agents implement the `CodingAgent` interface. For details on how to integrate new CLI tools as Chanakya sub-agents, refer to the [Adding an Agent](./adding-an-agent.md) documentation.

```typescript
interface CodingAgent {
  name: string
  available(): Promise<boolean>
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
  wait?(proc: ChildProcess): Promise<{ exitCode: number | null }>
}
```

**GeminiAgent** — spawns `gemini` CLI with `--yolo` flag (non-interactive). Writes `.gemini/settings.json` to the sandbox workdir so the agent picks up the chanakya MCP server. Parses token usage from Gemini's JSON output.

**ClaudeAgent** — spawns `claude` CLI. Writes CLAUDE.md + `.claude/settings.json` with chanakya MCP config. Parses token usage from Claude's output format.

**Auto-selection.** When `--agent auto` (default), `selectAgent()` (`src/agents/catalog.ts`) scores every available `(agent, model)` pair via seven composable scorers (`availability`, `quota`, `constraints`, `effort`, `bench`, `priority`, `cost`) in a weighted ParamScorer ensemble, and returns the highest-scoring combination. Catalog entries: `AGENT_CATALOG` in `src/agents/catalog.ts`. Drop-in extensions: `~/.chanakya/agents.d/*.json` loaded by `src/agents/registry.ts`. Full design: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md`. User-facing reference: `docs/tooling.md`.

---

## MCP toolset

Each agent run gets a fresh HTTP MCP server (random port). The 13 tools are sandboxed to `sandbox.root` — agents cannot reach outside their worktree.

Tool execution flow:
```
agent → HTTP POST /mcp → ChanakayMCPServer
  → session.append('tool_call')
  → toolset.execute(name, args)
  → session.append('tool_result')
  → return result
```

Safety filter in `run_command` blocks destructive patterns before execution.

---

## Token tracking

Every `report_tokens` call (from agent) and every harness-captured token count writes to `token_usage` with `(run_id, task_id, source, input, output, cached)`. `chanakya tokens <run-id>` aggregates and displays these.

---

## Parallelism

`chanakya run-parallel` uses `Promise.allSettled` — one `RunCoordinator.execute()` per intent, all running concurrently. Each gets an independent sandbox, MCP server, and SQLite run record. Results are printed after all settle.

Inside a single run, the `TaskGraph` + `RunBus` architecture is designed to support fan-out: when `task:ready` fires, a free worker picks it up. Currently the coordinator spawns one root task; multi-task decomposition is the natural next step.
