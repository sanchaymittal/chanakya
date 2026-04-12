# Chanakya Phase 5 — Multi-Agent DAG Design

**Date:** 2026-04-12
**Status:** Approved — pending implementation plan

---

## Goal

Enable chanakya to build chanakya. A single `chanakya run "<intent>"` spawns a root AgentNode that can decompose work into subtasks via `register_task`, each running as an independent AgentNode with its own sandbox. RunCoordinator manages the DAG reactively. The run completes when all tasks are done and diffs are merged.

Success criterion: an integration test where a stub root agent registers two subtasks (one dependent on the other), all three agents write code to their sandboxes, and the final combined diff contains changes from all three.

---

## Scope

**In scope:**
- `RunBus` — in-process EventEmitter, SQLite-persisted
- `TaskGraph` — DAG with cycle detection and cascade failure
- `SQLite tasks table` — persistent task state
- `RunCoordinator` rewrite — purely reactive, bus-driven
- 5 new coordination tools: `register_task`, `get_task_status`, `get_task_result`, `get_run_graph`, `task_failed`
- `session_read` tool
- `ToolRegistry` coordination-aware assembly
- `Harness` context packet for subtask agents
- Sandbox merge with conflict handling
- `ObserverServer` — read-only HTTP server for external run visibility
- Unit + integration tests (stub agents, no real LLM)

**Out of scope:**
- `wake(sessionId)` crash recovery
- `max_tasks` / `max_depth` / `max_concurrent` limits
- Real LLM agent invocation in tests

---

## Architecture

### Event Flow (SQLite-first)

Every state change follows this order:

```
tool call
  → write to SQLite (source of truth)
  → emit on RunBus (EventEmitter)
  → RunCoordinator listener reacts
```

The EventEmitter is a notification layer only. SQLite is always consistent. On crash/restart, RunCoordinator can rebuild TaskGraph by replaying the `tasks` table.

### Component Overview

```
CLI
 └─ orchestrator.run(intent)
      └─ RunCoordinator.execute(intent)
           ├─ creates root TaskNode, subscribes to RunBus
           ├─ on task:ready  → spawn AgentNode
           ├─ on task:complete → merge sandbox → unblock deps
           ├─ on task:failed  → cascade to dependents
           └─ resolves when TaskGraph.isDone()

AgentNode (one per task — same as Phase 4)
  Sandbox (own git worktree)
  Session (JSONL events)
  ToolSet (Phase 4 tools + coordination tools)
  ChanakayMCPServer (own HTTP port)
  Harness (polls session.isComplete())

RunBus (one per run)
  Node.js EventEmitter
  Every emit() also writes to SQLite tasks table

TaskGraph (one per run, held by RunCoordinator)
  In-memory DAG — rebuilt from SQLite on restart
```

---

## TaskStatus

```typescript
type TaskStatus = 'pending' | 'ready' | 'running' | 'blocked' | 'completed' | 'failed'
```

**Transitions:**

```
register_task() called
  → pending  (SQLite insert, bus emits task:registered)
  → RunCoordinator evaluates deps:
      dependsOn[] empty → ready
      has unmet deps    → blocked

blocked → ready   (when all deps reach completed)
ready   → running  (RunCoordinator spawns AgentNode, bus emits task:running)
running → completed  (task_complete() called, bus emits task:complete)
running → failed     (task_failed() called or process exits without completing)
failed  → cascades to all tasks that dependOn this task → also failed
```

---

## TaskSpec

```typescript
interface TaskSpec {
  name: string           // human-readable, unique within run (used in dependsOn[])
  intent: string         // what the agent should do
  scope?: string[]       // file path prefixes this agent should write to (convention, not enforced)
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
}
```

`dependsOn[]` accepts task names (preferred) or taskIds. Cycle detection runs on every `register_task` call.

---

## New Components

### `src/runtime/run-bus.ts`

```typescript
type BusEvent =
  | 'task:registered'
  | 'task:ready'
  | 'task:running'
  | 'task:complete'
  | 'task:failed'

class RunBus extends EventEmitter {
  readonly runId: string
  // Write to SQLite FIRST, then emit on EventEmitter. Order is guaranteed.
  emitTask(event: BusEvent, taskId: string, payload?: Record<string, unknown>): void
}
```

### `src/runtime/task-graph.ts`

```typescript
interface TaskNode {
  taskId: string
  name: string
  spec: TaskSpec
  dependsOn: string[]      // resolved to taskIds at insertion
  status: TaskStatus
  diff?: string
  summary?: string
  createdAt: number
  updatedAt: number
}

class TaskGraph {
  add(taskId: string, spec: TaskSpec, dependsOn: string[]): void
  // throws TaskGraphCycleError if cycle detected (DFS)
  // throws TaskGraphDuplicateNameError if name already taken in this run

  transition(taskId: string, to: TaskStatus): void
  readyTasks(): TaskNode[]          // status === 'ready'
  isDone(): boolean                  // all tasks are completed or failed
  get(nameOrId: string): TaskNode | undefined
  allNodes(): TaskNode[]
}
```

### `src/coordinator/run-coordinator.ts` (rewritten)

```typescript
class RunCoordinator {
  async execute(opts: {
    intent: string
    agent?: string
    model?: string
    baseBranch?: string
  }): Promise<WorkOutput>
}
```

Internal flow:
1. Create `RunBus` and `TaskGraph`
2. Insert root task (name: `"root"`, intent from opts) → `pending` → `ready`
3. Subscribe to bus events
4. `task:ready` handler: spawn `AgentNode` with coordination-aware ToolSet
5. `task:complete` handler: merge sandbox branch → check newly unblocked tasks → transition them to `ready`
6. `task:failed` handler: cascade failure to dependents
7. Resolve promise when `taskGraph.isDone()`
8. Return combined diff (all merged sandbox diffs concatenated)

### `src/runtime/harness.ts` (modified)

`Harness.run()` now accepts a `contextPacket` injected into the agent's starting prompt:

```typescript
interface ContextPacket {
  runGoal: string       // overall run intent
  taskName: string      // this task's name
  taskId: string        // this task's ID
  taskIntent: string    // what this task should do
}
```

The context packet is passed as the intent string to `agent.start()`, formatted as:

```
Run goal: <runGoal>
Your task [<taskName>]: <taskIntent>
Call task_complete() when your work is done, or task_failed() if you cannot proceed.
```

---

## New Tools

### `register_task`

```typescript
// Input
{ spec: TaskSpec, dependsOn: string[] }

// Output
{ taskId: string, name: string }

// Errors
{ error: "cycle detected: A → B → A" }
{ error: "duplicate task name: 'implement auth'" }
```

Flow: validate spec → resolve `dependsOn[]` names to taskIds (via `TaskGraph.get(name)`) → cycle check → SQLite insert (pending) → evaluate deps → SQLite update (ready or blocked) → RunBus.emitTask → return taskId.

Name resolution happens in the tool handler before `TaskGraph.add()`. If a name in `dependsOn[]` is not found, the tool returns `{ error: "unknown task name: '<name>'" }`.

### `task_failed`

```typescript
// Input
{ reason: string }

// Output
{ ok: true }
```

Marks the calling agent's task as failed. Requires a new `Session.markFailed(reason)` method (mirrors `markComplete` from Phase 4 — sets `_complete = true` so Harness polling exits). Cascade runs in RunCoordinator on `task:failed` event.

### `get_task_status`

```typescript
// Input
{ nameOrId: string }

// Output
{ taskId: string, name: string, status: TaskStatus }
```

Reads from SQLite tasks table.

### `get_task_result`

```typescript
// Input
{ nameOrId: string }

// Output
{ taskId: string, name: string, status: TaskStatus, diff?: string, summary?: string }
// or { error: "task not found" } | { error: "task not yet completed" }
```

### `get_run_graph`

```typescript
// Input
{}  // no args — returns graph for the current run

// Output
{
  runId: string,
  tasks: Array<{
    taskId: string,
    name: string,
    status: TaskStatus,
    dependsOn: string[],
    summary?: string
  }>
}
```

### `session_read`

```typescript
// Input
{ sessionId: string }

// Output
{ events: SessionEvent[] }
```

Reads from the target session's JSONL file. Any agent can read any session within the same run.

---

## ObserverServer

A lightweight read-only HTTP server started by RunCoordinator when a run begins. Allows any external agent, tool, or human to observe the live state of a run without needing internal MCP access.

```typescript
class ObserverServer {
  readonly port: number
  readonly url: string   // http://127.0.0.1:<port>

  start(): Promise<void>
  stop(): Promise<void>
}
```

**Single endpoint:**
```
GET /
→ {
    runId: string,
    status: RunState,
    tasks: Array<{
      taskId: string,
      name: string,
      status: TaskStatus,
      dependsOn: string[],
      summary?: string
    }>
  }
```

**Discovery:** When RunCoordinator starts the observer, it writes the URL to `.chanakya/runs/<runId>/observer-url`. Any process on the same machine can read this file to find the endpoint. Agents can call it via `run_command("curl http://127.0.0.1:<port>/")`.

**Lifecycle:** Started at run begin, stopped when `RunCoordinator.execute()` resolves (success or failure). Read-only — no state mutations via this server.

**Out of scope for Phase 5:** `launch_run`, authentication, remote access, streaming/SSE.

---

## SQLite Schema Addition

```sql
CREATE TABLE IF NOT EXISTS tasks (
  task_id    TEXT    PRIMARY KEY,
  run_id     TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  intent     TEXT    NOT NULL,
  scope      TEXT,             -- JSON array of path prefixes
  agent      TEXT,
  model      TEXT,
  depends_on TEXT    NOT NULL, -- JSON array of taskIds
  status     TEXT    NOT NULL DEFAULT 'pending',
  diff       TEXT,
  summary    TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs(run_id)
);

CREATE INDEX IF NOT EXISTS idx_tasks_run_id ON tasks(run_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_run_name ON tasks(run_id, name);
```

New query functions in `src/memory/sqlite.ts`:
- `insertTask(task: TaskNode): void`
- `updateTaskStatus(taskId: string, status: TaskStatus, diff?: string, summary?: string): void`
- `getTaskByName(runId: string, name: string): TaskNode | undefined`
- `getTaskById(taskId: string): TaskNode | undefined`
- `getTasksByRun(runId: string): TaskNode[]`

---

## ToolRegistry: Coordination-Aware Assembly

```typescript
// Phase 4 (unchanged)
ToolRegistry.assemble(sandbox: Sandbox, session: Session): ToolSet

// Phase 5 (new)
ToolRegistry.assembleWithCoordination(
  sandbox: Sandbox,
  session: Session,
  bus: RunBus,
  graph: TaskGraph
): ToolSet
```

The coordination assembly includes all 6 Phase 4 tools plus: `register_task`, `task_failed`, `get_task_status`, `get_task_result`, `get_run_graph`, `session_read`.

---

## Sandbox Merging

When RunCoordinator handles `task:complete`:

1. `git fetch` the task's sandbox branch into coordinator sandbox
2. `git merge --no-commit --no-ff <task-branch>`
3. If clean: `git commit -m "merge: <taskName> (<taskId>)"` → continue
4. If conflict:
   - `git merge --abort`
   - Call `task.transition(taskId, 'failed')` with reason `"merge conflict in: <conflicting files>"`
   - Emit `task:failed` on bus → cascade to dependents
   - Conflict surfaces in run result as a failed task — no silent data loss

RunCoordinator creates a **coordinator sandbox** (its own git worktree from `baseBranch`) in addition to the per-task sandboxes. This is separate from any task's sandbox and is where all merges land. Each task AgentNode also gets its own sandbox (same as Phase 4). Total sandboxes per run: 1 coordinator + 1 per task.

All task branches are merged into the coordinator sandbox sequentially in completion order.

---

## Error Handling

| Scenario | Detection | Response |
|----------|-----------|----------|
| Agent calls `task_failed(reason)` | Explicit tool call | SQLite update → bus `task:failed` → cascade |
| Agent process exits without `task_complete` | `process.on('exit')` in Harness | Same path as task_failed, reason: "process exited without completing" |
| `register_task` with cycle | DFS in TaskGraph.add() | Return error to agent, no SQLite write |
| `register_task` with duplicate name | Check in TaskGraph.add() | Return error to agent, no SQLite write |
| Sandbox merge conflict | `git merge` exit code | task:failed with conflict details, cascade |

No timeouts. Agent liveness is determined by process exit only.

---

## File Layout

**New files:**
```
src/types/task.ts                    — TaskStatus, TaskSpec, TaskNode types
src/runtime/run-bus.ts
src/runtime/task-graph.ts
src/runtime/observer-server.ts
src/tools/register-task.ts
src/tools/task-failed.ts
src/tools/get-task-status.ts
src/tools/get-task-result.ts
src/tools/get-run-graph.ts
src/tools/session-read.ts
tests/unit/run-bus.test.ts
tests/unit/task-graph.test.ts
tests/unit/coordination-tools.test.ts
tests/integration/multi-agent-dag.test.ts
```

**Modified files:**
```
src/coordinator/run-coordinator.ts   — full rewrite
src/runtime/harness.ts              — context packet injection
src/runtime/tool-registry.ts        — assembleWithCoordination()
src/tools/index.ts                  — export new tools
src/memory/sqlite.ts                — tasks table + 5 new queries
```

**Unchanged from Phase 4:**
```
src/runtime/sandbox.ts
src/runtime/session.ts
src/runtime/mcp-server.ts
src/runtime/tool-set.ts
src/agents/gemini-agent.ts
src/agents/claude-agent.ts
src/core/orchestrator.ts
src/core/state-machine.ts
```

---

## Integration Test Specification

**File:** `tests/integration/multi-agent-dag.test.ts`

**Test 1: Three-agent DAG with sequential dependency**

Setup: Three stub agents that connect via MCP and call tools:
- Stub root: calls `register_task({name:"impl", intent:"..."}, [])`, `register_task({name:"tests", intent:"..."}, ["impl"])`, `task_complete("decomposed")`
- Stub impl: writes `src/tools/stub-tool.ts` to its sandbox, calls `task_complete("done")`
- Stub tests: calls `get_task_result("impl")`, writes `tests/stub-tool.test.ts`, calls `task_complete("done")`

Assertions:
- All 3 tasks reach `completed` status in SQLite
- `get_run_graph` returns correct DAG structure
- Final diff contains both `src/tools/stub-tool.ts` and `tests/stub-tool.test.ts`
- Task "tests" started only after "impl" completed

**Test 2: Merge conflict detection**

Setup: Two stub agents both write to `src/conflict.ts` with different content.

Assertions:
- One task reaches `completed`, the other reaches `failed`
- Failed task reason contains "merge conflict"
- No data corruption in coordinator sandbox

**Test 3: Cascade failure**

Setup: Stub agent-A calls `task_failed("cannot proceed")`. Stub agent-B depends on A.

Assertions:
- Agent-B status is `failed` without being spawned
- Run result status is `failure`

**Test 4: Cycle detection**

Setup: Stub root calls `register_task({name:"A"}, ["B"])` then `register_task({name:"B"}, ["A"])`.

Assertions:
- Second `register_task` returns error `"cycle detected"`
- Only one task in SQLite
