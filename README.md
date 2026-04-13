# Chanakya Project

This project implements a multi-agent coordination platform.

## Using Chanakya as an MCP Server

To integrate Chanakya as an MCP server with Claude Code, use the following configuration:

```json
{
  "command": ["node", "dist/cli/index.js", "serve", "--stdio"],
  "args": [],
  "tools": [
    {
      "name": "start_run",
      "description": "Starts a new run of the multi-agent system."
    },
    {
      "name": "spawn_agent",
      "description": "Spawns a new agent to execute a specific task within a run."
    },
    {
      "name": "spawn_agents_parallel",
      "description": "Spawns multiple agents in parallel to execute independent tasks within a run."
    },
    {
      "name": "spawn_reviewer",
      "description": "Spawns a reviewer agent to review the work of other agents."
    },
    {
      "name": "get_run_status",
      "description": "Retrieves the current status of a multi-agent run."
    }
  ]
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
  "agentId": "agent-123",
  "status": "spawned",
  "message": "Agent 'agent-123' successfully spawned with task 'analyze-logs'."
}
```