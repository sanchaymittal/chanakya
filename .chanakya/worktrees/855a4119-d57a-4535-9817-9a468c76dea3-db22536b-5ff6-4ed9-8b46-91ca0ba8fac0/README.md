## Using Chanakya as an MCP Server

Add to your Claude Code `--mcp-config` or `~/.claude/mcp_servers.json`:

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

### Available tools

| Tool | Description |
|------|-------------|
| `start_run` | Create a coordination context → `{ runId }` |
| `spawn_agent` | Spawn one sub-agent, returns when done → `{ taskId, status, prUrl?, diff, summary, artifacts, error? }` |
| `spawn_agents_parallel` | Spawn N agents concurrently → `[result, ...]` |
| `spawn_reviewer` | Review a PR with a fresh agent → `{ approved, comments, prUrl }` |
| `get_run_status` | List all tasks in a run → `{ tasks: [...] }` |

### Example (Claude Code session)

```
// Start a run
start_run({ intent: "add auth to the API" })
→ { runId: "abc-123" }

// Spawn agents in parallel
spawn_agents_parallel({ runId: "abc-123", tasks: [
  { name: "write-auth", intent: "implement JWT auth middleware" },
  { name: "write-tests", intent: "write tests for auth middleware" },
]})
→ [{ prUrl: "https://github.com/.../pull/10", ... }, { prUrl: "https://github.com/.../pull/11", ... }]

// Review a PR
spawn_reviewer({ runId: "abc-123", prUrl: "https://github.com/.../pull/10", criteria: "check token expiry handling" })
→ { approved: true, comments: ["token expiry handled correctly"] }
```