# Chanakya Project

This project implements a multi-agent coordination platform.

## Using Chanakya as an MCP Server

To integrate Chanakya as an MCP server with Claude Code, use the following configuration:

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

### Tool Descriptions

| Tool Name             | Description                                                   |
| :-------------------- | :------------------------------------------------------------ |
| `start_run`           | Starts a new run of the multi-agent system.                   |
| `spawn_agent`         | Spawns a new agent to execute a specific task within a run.   |
| `spawn_agents_parallel` | Spawns multiple agents in parallel to execute independent tasks within a run. |
| `spawn_reviewer`      | Spawns a reviewer agent to review the work of other agents.   |
| `get_run_status`      | Retrieves the current status of a multi-agent run.            |

### `spawn_agent` Result Example

The `spawn_agent` tool typically returns a result object similar to this:

```json
{
  "taskId": "a1b2c3d4-...",
  "status": "success",
  "prUrl": "https://github.com/org/repo/pull/42",
  "diff": "diff --git a/src/auth.ts ...",
  "summary": "Fixed session token expiry check",
  "artifacts": []
}
```