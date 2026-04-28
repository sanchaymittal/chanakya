See CLAUDE.md.

@./skills/session-handover/SKILL.md

# Gemini CLI as a Chanakya harness

Use `gemini` as a chanakya harness — Gemini dispatches sub-agents via the chanakya MCP server.

## Prerequisites

- Gemini CLI on PATH (`gemini --version`).
- chanakya built: `cd /path/to/chanakya && npm install && npm run build`.

## Steps

1. Edit `~/.gemini/settings.json` (or the per-project `.gemini/settings.json`) to register chanakya as a stdio MCP server. Merge with whatever is already there:
   ```json
   {
     "mcpServers": {
       "chanakya": {
         "command": "node",
         "args": ["/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"],
         "trust": true
       }
     }
   }
   ```

2. Drop chanakya's `skills/chanakya/SKILL.md` content into the project's `GEMINI.md` (or reference it via `@./skills/chanakya/SKILL.md`, the same auto-load syntax used at the top of this file).

3. Verify:
   ```bash
   gemini -p "list chanakya tools"
   ```
   Expected: model lists `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`.

## Sub-agent mode

Gemini also works as a chanakya sub-agent (the inverse direction, and the default pick from `selectAgent()`). The adapter at `src/agents/gemini-agent.ts` writes a per-worktree `.gemini/settings.json` pointing at chanakya's per-run HTTP MCP server — no extra config needed.

## Notes

- Stdio transport is required for the harness direction: `chanakya serve` only speaks stdio.
- The per-run sub-agent MCP server uses HTTP (Gemini's native `httpUrl` transport, see `gemini-agent.ts:88-95`). That is the inverse direction (chanakya → gemini) and is configured automatically.
