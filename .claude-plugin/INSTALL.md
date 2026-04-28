# Claude Code harness install for Chanakya

Use Claude Code as a chanakya harness — Claude Code dispatches sub-agents via the chanakya MCP server, and the chanakya skills give the orchestrator session lean dispatch discipline.

## Prerequisites

- Claude Code on PATH (`claude --version`).
- chanakya built: `cd /path/to/chanakya && npm install && npm run build`.

## Register Chanakya as an MCP server

Add chanakya to `~/.claude/settings.json` (global) or `.claude/settings.json` (per-project):

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

Restart Claude Code so it picks up the new server.

## Install the chanakya skills (plugin form)

The chanakya orchestrator discipline (when to dispatch vs. when not to) ships as a Claude plugin. Install:

1. **Locate your Claude plugins directory.** Path varies by environment; consult Claude Code's plugin docs.

2. **Copy this `.claude-plugin/` directory** into the plugins directory, keeping the sibling `skills/` directory accessible at the relative path referenced in `plugin.json` (`../skills/`):
   ```bash
   cp -r /abs/path/to/chanakya/.claude-plugin /path/to/claude/plugins/chanakya-skills
   cp -r /abs/path/to/chanakya/skills         /path/to/claude/plugins/chanakya-skills/skills
   ```
   Resulting layout:
   ```
   /path/to/claude/plugins/chanakya-skills/
   ├── .claude-plugin/plugin.json
   └── skills/
       ├── chanakya/SKILL.md
       └── session-handover/SKILL.md
   ```

3. **Restart Claude Code.** The `chanakya` and `session-handover` skills should now be discoverable.

## Verify

```bash
claude "list chanakya tools"
```

Expected: model lists `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`.

## Sub-agent mode

Claude Code also works as a chanakya sub-agent (the inverse direction). The adapter at `src/agents/claude-agent.ts` wires a stdio MCP transport via `subagent-mcp-stdio.js` (bypasses an upstream Claude CLI 2.1.x StreamableHTTP issue, see `docs/cli.md` § `--agent claude-code`). No extra config needed.
