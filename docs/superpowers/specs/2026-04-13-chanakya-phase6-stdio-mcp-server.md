# Chanakya Phase 6 — stdio MCP Server + PR-First Task Execution

## Goal

Make chanakya usable by any coding agent as a managed-agent runtime. An orchestrating agent (Claude Code, Gemini, or any future agent) connects to chanakya via MCP and spawns sub-agents — provider-agnostic, model-agnostic — each working in an isolated git worktree and delivering results as pull requests.

> "Chanakya is a tooling like git, which can be used to create Managed-Agents(Sub-agents) agnostic to coding agent and models."

## Context

Phase 5 delivered a working multi-agent DAG coordinator. Phase 6 bridges the gap between chanakya's internal coordination runtime and the coding agent that orchestrates it — exposing chanakya as an MCP server so any coding agent can call it directly, without needing to be inside chanakya's process.

Phase 6 also introduces PR-first task delivery: each sub-agent task results in a PR, not a direct merge. This cuts orchestrator token usage (no diff in context), enables async review, and surfaces merge conflicts naturally through the PR flow.

## Architecture

Two MCP layers:

```
Orchestrating agent (Claude Code / Gemini / any)
  │
  │  stdio MCP (new)
  ▼
Chanakya Coordination Server          ← new: chanakya serve --stdio
  │  tools: start_run, spawn_agent, spawn_agents_parallel, spawn_reviewer, get_run_status
  │
  ├── RunCoordinator (existing)
  │     RunBus, TaskGraph, Harness, Session
  │
  └── per-task HTTP MCP server (existing)
        tools: read_file, write_file, run_command, task_complete, register_task, ...
        ▲
        │ connects
      Sub-agent (Gemini / Claude)
        working in isolated git worktree
        pushes branch → creates PR
```

**What stays unchanged:** RunBus, TaskGraph, Harness, Session, Sandbox worktree creation, all existing MCP tools.

**What changes in RunCoordinator:** after task success, push branch + create PR instead of merging into coordinator sandbox. Coordinator sandbox removed entirely.

**What's new in Sandbox:** `push(remote?)` and `createPR(title, body)` wrapping `git push` + `gh pr create`.

## Tool API (stdio MCP server)

### `start_run`
```typescript
input:  { intent: string, baseBranch?: string }
output: { runId: string }
```
Creates a coordination context. All subsequent calls reference `runId`.

### `spawn_agent`
```typescript
input:  { runId: string, name: string, intent: string, agent?: 'gemini' | 'claude-code' | 'auto' }
output: { taskId: string, status: 'success' | 'failure', prUrl?: string, diff: string, summary: string, artifacts: string[], error?: string }
```
Spawns one sub-agent. Blocks until the agent calls `task_complete` or exits. On success, commits work, pushes branch, creates PR. Returns PR URL and diff. `agent` defaults to `'auto'`.

### `spawn_agents_parallel`
```typescript
input:  { runId: string, tasks: Array<{ name: string, intent: string, agent?: string }> }
output: Array<{ taskId, status, prUrl, diff, summary, artifacts, error? }>
```
Spawns N agents concurrently, each in its own worktree. Resolves when all complete. Each task creates its own PR. Merge conflicts surface at PR merge time — not handled here.

### `spawn_reviewer`
```typescript
input:  { runId: string, prUrl: string, criteria?: string }
output: { taskId: string, approved: boolean, comments: string[], prUrl: string }
```
Spawns a fresh reviewer agent with the PR URL and optional criteria. Agent reads the PR diff via `gh pr diff`, runs tests if applicable, calls `task_complete` with review result. Returns approval decision and comments.

### `get_run_status`
```typescript
input:  { runId: string }
output: { tasks: Array<{ taskId, name, status, prUrl? }> }
```
Returns current status of all tasks in the run. Non-blocking.

## Data Flow

### Single agent task
```
start_run(intent)
  → runId

spawn_agent(runId, "write-tests", "write unit tests for auth module")
  1. Sandbox.create()      → git worktree on branch chanakya/<runId>/write-tests
  2. Harness.run()         → Gemini works, calls task_complete("added 12 tests")
  3. sandbox.commitAll()   → git commit -m "chanakya: write-tests"
  4. sandbox.push()        → git push origin <branch>
  5. sandbox.createPR()    → gh pr create → https://github.com/org/repo/pull/42
  6. sandbox.remove()      → worktree cleanup
  ← { status: "success", prUrl: "https://...pull/42", diff: "...", summary: "added 12 tests" }

spawn_reviewer(runId, prUrl, "tests must cover happy path and error cases")
  1. Sandbox.create()      → fresh worktree (read context only)
  2. Harness.run()         → Gemini runs gh pr diff, reads files, calls task_complete
  3. sandbox.remove()
  ← { approved: true, comments: ["covers happy path", "missing timeout test"] }
```

### Parallel agents
```
spawn_agents_parallel(runId, [
  { name: "fix-auth",    intent: "fix the session token expiry bug" },
  { name: "write-tests", intent: "write tests for the auth module" },
  { name: "update-docs", intent: "update README auth section" },
])
→ all 3 worktrees created concurrently
→ each pushes its own branch, creates its own PR
← [result1, result2, result3]  resolved when all 3 complete
```

### CLI usage (chanakya serve)
```bash
# In Claude Code --mcp-config:
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

## Implementation Scope

### New files
- `src/runtime/chanakya-mcp-stdio.ts` — stdio MCP server, exposes 5 coordination tools
- `src/cli/commands/serve.ts` — `chanakya serve --stdio` command

### Modified files
- `src/runtime/sandbox.ts` — add `push()` and `createPR(title, body)` methods
- `src/coordinator/run-coordinator.ts` — replace `_mergeIntoCoordinator` + coordinator sandbox with push+PR flow; remove `_coordinatorSandbox`
- `src/cli/index.ts` — add `serve` command

### Unchanged
RunBus, TaskGraph, Harness, Session, all existing MCP tools, ChanakayMCPServer (per-task HTTP server), all agents (GeminiAgent, ClaudeAgent).

## Error Handling

- `spawn_agent` returns `{ status: 'failure', error: '...' }` — never throws. Orchestrator decides whether to retry.
- `spawn_agents_parallel` returns results for all tasks including failures — partial success is valid.
- `sandbox.push()` fails if remote not configured → return error in result.
- `sandbox.createPR()` fails if `gh` not authenticated → return error, include diff so orchestrator can still inspect changes.

## Testing

- Unit: `spawn_agent` with mock Harness returns correct result shape
- Unit: `spawn_agents_parallel` runs N tasks concurrently, returns N results
- Unit: `spawn_reviewer` spawns agent with PR URL in context
- Integration: `chanakya serve --stdio` + Claude Code MCP config → end-to-end spawn → PR created
- Integration test skipped if `gh` not authenticated (graceful skip like gemini/claude tests)

## Out of Scope

- Automatic PR merge after review approval (future phase)
- Multi-turn reviewer conversations (reviewer runs once, returns result)
- `chanakya serve --http` daemon mode (future phase)
- Wake/crash recovery for long-running runs
- Max task / depth limits
