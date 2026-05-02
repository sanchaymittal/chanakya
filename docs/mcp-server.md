# MCP Server

Chanakya exposes two MCP interfaces:

1. **Host-facing MCP** — `chanakya serve --stdio` — lets Claude Code (or any host agent) orchestrate runs
2. **Agent-facing MCP** — per-run HTTP server — tools available inside each spawned agent's context

---

## Host-facing MCP (`chanakya serve`)

Run Chanakya as an stdio MCP server so your orchestrator agent can call it:

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

### Tools

#### `start_run`

Start a new orchestrated run. Returns a run ID for tracking.

```json
{
  "intent": "fix the race condition in the job queue processor"
}
```

#### `spawn_agent`

Spawn a single agent for a specific task. Blocks until the agent completes.
Host-facing `spawn_agent` defaults to `publishMode: "none"`: summary + diff only, no auto-PR.
Set `publishMode: "pr"` when you explicitly want chanakya to commit/push/open a PR.

```json
{
  "runId": "a1b2c3d4-...",
  "name": "api-users-validation",
  "intent": "add input validation to POST /api/users",
  "agent": "gemini",
  "model": "gemini-2.5-flash",
  "intentCategory": "coding",
  "publishMode": "pr"
}
```

Returns:
```json
{
  "taskId": "a1b2c3d4-...",
  "status": "success",
  "diff": "diff --git a/src/api/users.ts ...",
  "summary": "Added zod schema validation to POST /api/users",
  "artifacts": []
}
```

If `publishMode` is `"pr"` and PR creation succeeds, the result also includes:

```json
{
  "prUrl": "https://github.com/org/repo/pull/42"
}
```

#### `spawn_agents_parallel`

Spawn multiple agents in parallel for independent tasks.

```json
{
  "runId": "a1b2c3d4-...",
  "tasks": [
    { "name": "auth-rate-limit", "intent": "add rate limiting to /api/auth", "intentCategory": "coding", "publishMode": "pr" },
    { "name": "incident-research", "intent": "trace the flaky auth integration failure", "intentCategory": "reasoning", "publishMode": "none" }
  ]
}
```

#### `spawn_reviewer`

Spawn a reviewer agent over the output of a previous task.

```json
{
  "taskId": "a1b2c3d4-...",
  "criteria": "Check for security issues and test coverage"
}
```

#### `get_run_status`

Poll the status of an active run.

```json
{
  "runId": "a1b2c3d4-..."
}
```

Returns current state, task statuses, and any available output.

#### `get_thread_events`

Read the event log for one sub-agent thread. Returns `agent_started`, `tool_call`, `tool_result`, `agent_complete` events in order.

```json
{ "threadId": "b2c3d4e5-..." }
```

---

## Agent-facing MCP (per-run HTTP server)

Every spawned agent gets a fresh HTTP MCP server on a random port. The server is scoped to the agent's sandbox (git worktree) — all file operations are contained within it.

Agents call these tools by sending MCP requests to the URL passed in their startup prompt.

### File tools

#### `read_file`
```json
{ "path": "src/auth/middleware.ts" }
```
Returns file contents. Path is relative to sandbox root.

#### `write_file`
```json
{
  "path": "src/auth/middleware.ts",
  "content": "..."
}
```
Writes file, creates parent directories as needed.

### Shell tool

#### `run_command`
```json
{ "cmd": "npm test -- --testPathPattern=auth" }
```
Executes in sandbox root. 30s timeout. Max 20,000 chars output.

Blocked patterns: `rm -rf /`, fork bombs (`:(){...}`), `mkfs`, `dd if=`, writes to `/dev/sd*`.

### Completion tools

#### `task_complete`
```json
{ "summary": "Fixed token expiry check — changed < to <=" }
```
Signals success. Harness stops polling, captures diff.

#### `task_failed`
```json
{ "reason": "Cannot reproduce — missing test fixtures for payment module" }
```
Signals failure. Harness records reason, marks task failed.

### DAG tools

#### `register_task`
```json
{
  "name": "write-tests",
  "intent": "Write unit tests for the new validation logic",
  "depends_on": ["implement-validation"]
}
```
Register a subtask in the run's DAG.

#### `get_task_status`
```json
{ "taskId": "b2c3d4e5-..." }
```
Returns: `pending`, `ready`, `running`, `completed`, `failed`.

#### `get_task_result`
```json
{ "taskId": "b2c3d4e5-..." }
```
Returns summary and diff from a completed task.

#### `get_run_graph`
```json
{}
```
Returns the full DAG — all tasks, statuses, dependencies.

### Utility tools

#### `git_diff`
```json
{}
```
Returns staged diff (if uncommitted) or `git diff base...HEAD` (if committed).

#### `session_read`
```json
{}
```
Returns the current session's event log. Useful for agents that need to introspect prior tool calls.

#### `graphify_query`
```json
{ "query": "how does token validation work in this codebase?" }
```
Queries the project knowledge graph (if graphify is configured). Returns relevant nodes and relationships.

#### `report_tokens`
```json
{
  "inputTokens": 12450,
  "outputTokens": 1832,
  "cachedTokens": 4200,
  "source": "gemini-2.5-flash"
}
```
Records token usage for this task. Visible via `chanakya tokens <run-id>`.
