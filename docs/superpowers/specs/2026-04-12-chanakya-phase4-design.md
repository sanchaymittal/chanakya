# Chanakya Phase 4 — Real Agent Harness: Single Gemini Agent Spawning

**Date:** 2026-04-12
**Status:** Approved for implementation
**Scope:** Phase 4 only — one working gemini-cli agent instance, end-to-end

---

## Goal

Make `chanakya run "<intent>"` actually spawn a gemini-cli subprocess that uses MCP tools to read/write files in an isolated worktree, records every interaction to a session log, and returns a captured diff. This is the foundation all future multi-agent work builds on.

**Success criteria:**
- `chanakya run "add a hello function to src/utils.ts"` completes without error
- gemini-cli is provably spawned (session log contains tool_call events)
- The file change is captured as a git diff in `result.json`
- The integration test passes and can be run in CI

---

## What Phase 1–3 Built (retained as-is)

- Types: `TaskSpec`, `ContextPacket`, `WorkOutput`, `RunState`, `CapabilityPack`
- State machine: `transition(state, event)` — still used by orchestrator
- DAG + Scheduler: `parallelBatches()` — retained, wired to RunCoordinator in Phase 5
- SQLite memory: runs/tasks/events tables — still used
- MemPalace JSONL: append-only event log — becomes the Session layer
- Artifact store: `writeRunState`, `writeResult`, etc. — still used
- CLI: `chanakya run / status / replay` — kept, `run` command rewired to new orchestrator path

**What gets replaced:**
- `src/runtime/spawner.ts` — replaced by `Harness` + `RunCoordinator`
- `src/adapters/cli/gemini.ts` and `src/adapters/cli/claude.ts` — replaced by `GeminiAgent` and `ClaudeAgent` in `src/agents/`
- `src/adapters/reasoning/` — retained for planner/reviewer use, not for coding agents
- `src/core/orchestrator.ts` — updated to delegate task execution to `RunCoordinator`

---

## Architecture

```
chanakya run "intent"
       │
       ▼
RunCoordinator
  creates TaskNode
  spawns AgentNode
       │
       ▼
AgentNode
  starts MCP server on random port
  creates worktree (Sandbox)
  starts Harness loop
       │
       ├── Harness calls GeminiAgent.start(sessionId, mcpPort)
       │     → gemini --mcp http://localhost:<port>
       │
       └── gemini makes tool calls → Harness routes to ToolSet
             read_file / write_file / run_command / git_diff
             graphify_query
             task_complete(summary)   ← ends the loop
                   │
                   ▼
             Session (MemPalace JSONL) records every event
             git diff captured from sandbox
             WorkOutput written to artifacts
```

---

## Components

### 1. `src/coordinator/run-coordinator.ts`

Single-task coordinator for Phase 4. Multi-task DAG comes in Phase 5.

```typescript
interface RunCoordinatorOptions {
  intent: string
  agent?: 'claude-code' | 'gemini' | 'auto'  // default: 'auto' → gemini
  model?: string                               // default: 'gemini-2.5-flash'
  baseBranch?: string
}

class RunCoordinator {
  async execute(opts: RunCoordinatorOptions): Promise<WorkOutput>
  // 1. Create TaskNode from intent
  // 2. Create AgentNode
  // 3. Await completion
  // 4. Return WorkOutput with diff
}
```

**Agent routing for 'auto':**
- Phase 4: `auto` always picks GeminiAgent (single-agent goal)
- Phase 5: `auto` will route based on task type and model availability

---

### 2. `src/runtime/mcp-server.ts`

Local stdio/HTTP MCP server started per AgentNode. Serves the ToolSet to the coding agent.

- Starts on a random available port (`0` → OS assigns)
- Registers tools from the assembled ToolSet
- Routes incoming `tools/call` requests to `toolset.execute(name, input)`
- Appends `tool_call` and `tool_result` events to the session
- Shuts down when the AgentNode harness ends

```typescript
class ChanakayMCPServer {
  constructor(toolset: ToolSet, session: Session)
  async start(): Promise<{ port: number; url: string }>
  async stop(): Promise<void>
}
```

---

### 3. `src/runtime/tool-registry.ts` + `src/runtime/tool-set.ts`

**ToolRegistry** holds all available tool constructors. **ToolSet** is an assembled instance scoped to one AgentNode.

```typescript
class ToolRegistry {
  static assemble(sandbox: Sandbox, session: Session, caps: CapabilityPack): ToolSet
}

class ToolSet {
  definitions(): MCPToolDefinition[]          // sent to agent at startup
  async execute(name: string, input: unknown): Promise<string>
}
```

Tools included in Phase 4 ToolSet:

| Tool | Input | Returns |
|------|-------|---------|
| `read_file` | `{ path: string }` | file contents as string |
| `write_file` | `{ path: string, content: string }` | `"ok"` |
| `run_command` | `{ cmd: string }` | stdout + stderr (truncated) |
| `git_diff` | `{}` | unified diff of all changes in sandbox |
| `graphify_query` | `{ question: string, files?: string[] }` | relevant subgraph as markdown |
| `task_complete` | `{ summary: string }` | signals harness to end loop |

All filesystem tools are **sandboxed to the worktree root** — path traversal outside the worktree returns an error.

---

### 4. `src/tools/` — Individual tool implementations

One file per tool. Each exports a function matching:
```typescript
type ToolFn = (input: unknown, ctx: ToolContext) => Promise<string>
interface ToolContext { sandboxRoot: string; session: Session }
```

Files:
- `src/tools/read-file.ts`
- `src/tools/write-file.ts`
- `src/tools/run-command.ts`
- `src/tools/git-diff.ts`
- `src/tools/graphify-query.ts`
- `src/tools/task-complete.ts` — sets a completion flag the Harness polls

---

### 5. `src/runtime/harness.ts`

The stateless loop that drives one coding agent through tool calls until it signals done.

```typescript
class Harness {
  async run(agent: CodingAgent, toolset: ToolSet, session: Session): Promise<WorkOutput>
}
```

Loop:
```
1. agent.start(sessionId, mcpServerUrl)
2. wait for task_complete signal OR agent process exit OR timeout
3. on each tool_call: session.append(tool_call_event)
4. on task_complete: capture git diff, build WorkOutput, return
5. on timeout / error: session.append(error_event), return failure WorkOutput
```

The harness does **not** call the agent in a request/response loop — the agent drives itself via MCP. The harness just monitors the session and waits for the `task_complete` signal.

---

### 6. `src/agents/gemini-agent.ts`

```typescript
class GeminiAgent implements CodingAgent {
  name = 'gemini'
  constructor(model = 'gemini-2.5-flash')

  async available(): Promise<boolean>   // which gemini
  async start(sessionId: string, mcpUrl: string): Promise<ChildProcess>
  // spawns: gemini --mcp <mcpUrl> -p "<system prompt with sessionId>"
}
```

The system prompt passed to gemini tells it:
- Its session ID
- That it must use tools to read/write files (no direct file access)
- That it must call `task_complete` when done

---

### 7. `src/agents/claude-agent.ts`

```typescript
class ClaudeAgent implements CodingAgent {
  name = 'claude-code'
  constructor(model = 'claude-sonnet-4-6')

  async available(): Promise<boolean>
  async start(sessionId: string, mcpUrl: string): Promise<ChildProcess>
  // spawns: claude --mcp <mcpUrl> -p "<prompt>"
}
```

---

### 8. `src/agents/index.ts` — CodingAgent interface

```typescript
interface CodingAgent {
  name: string
  available(): Promise<boolean>
  start(sessionId: string, mcpUrl: string): Promise<ChildProcess>
}
```

---

### 9. `src/runtime/sandbox.ts` (refactor of `worktree.ts`)

Rename and extend `worktree.ts` → `sandbox.ts`. Adds:
- `sandbox.root` — absolute path of worktree
- `sandbox.diffSinceBase()` — runs `git diff` and returns unified diff string
- `sandbox.commitAll(message)` — stages and commits all changes
- Retains `create()` and `remove()`

---

### 10. Updated `src/core/orchestrator.ts`

Thin wrapper: receives intent from CLI → delegates to `RunCoordinator.execute()` → returns result. Retains state machine transitions and SQLite/MemPalace writes for status/replay commands.

---

## Session Event Schema

Every event written to `.chanakya/events/<sessionId>.jsonl`:

```jsonc
{ "type": "run_started",    "runId": "...", "intent": "...", "ts": "..." }
{ "type": "task_created",   "taskId": "...", "agent": "gemini", "ts": "..." }
{ "type": "agent_started",  "taskId": "...", "pid": 1234, "ts": "..." }
{ "type": "tool_call",      "taskId": "...", "tool": "read_file", "input": {...}, "ts": "..." }
{ "type": "tool_result",    "taskId": "...", "tool": "read_file", "output": "...", "ts": "..." }
{ "type": "task_complete",  "taskId": "...", "summary": "...", "ts": "..." }
{ "type": "run_complete",   "runId": "...", "status": "success", "ts": "..." }
```

---

## Integration Test

`tests/integration/spawn-gemini.test.ts`

**Test 1 — Agent spawns:**
- Run `chanakya run "write 'hello' to .chanakya-test-output.txt"`
- Assert: `.chanakya-test-output.txt` exists in the result
- Assert: session JSONL contains at least one `tool_call` event for `write_file`
- Assert: `result.json` has `status: 'success'`

**Test 2 — Tools are sandboxed:**
- Agent attempts `read_file` with path `../../etc/passwd`
- Assert: tool returns an error, agent session records `tool_result` with error
- Assert: run does not crash

**Test 3 — task_complete captures diff:**
- Run intent that writes a file
- Assert: `result.json` has a non-empty `diff` field

---

## File Layout After Phase 4

```
src/
  agents/
    index.ts          ← CodingAgent interface
    gemini-agent.ts   ← GeminiAgent
    claude-agent.ts   ← ClaudeAgent
  coordinator/
    run-coordinator.ts
  runtime/
    harness.ts
    mcp-server.ts
    tool-registry.ts
    tool-set.ts
    sandbox.ts        ← replaces worktree.ts
    context-builder.ts (unchanged)
    monitor.ts        (unchanged)
  tools/
    read-file.ts
    write-file.ts
    run-command.ts
    git-diff.ts
    graphify-query.ts
    task-complete.ts
  core/
    orchestrator.ts   ← updated to use RunCoordinator
    dag.ts            (unchanged)
    scheduler.ts      (unchanged)
    state-machine.ts  (unchanged)
  memory/ types/ artifacts/ cli/  (all unchanged)
```

---

## Out of Scope for Phase 4

- Multi-agent / parallel tasks (Phase 5)
- DAG-driven execution (Phase 5)
- Session recovery / `wake(sessionId)` (Phase 5)
- RunCoordinator task graph (Phase 5)
- Pi agent (future)
- Reviewer and memory-curator agents (Phase 5)
- `session_read` cross-agent coordination tool (Phase 5)
- `spawn_agent` tool (Phase 5)

---

## Dependencies

No new npm packages required. Uses:
- `child_process` (Node built-in) — spawn gemini/claude
- `net` (Node built-in) — find free port for MCP server
- `@modelcontextprotocol/sdk` — MCP server implementation (add to package.json)
- Existing: `better-sqlite3`, `uuid`, `chalk`, `commander`, `zod`
