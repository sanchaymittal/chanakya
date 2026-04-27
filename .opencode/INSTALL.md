# OpenCode harness install for Chanakya

Use OpenCode as a chanakya harness — OpenCode dispatches sub-agents via the chanakya MCP server.

## Steps

1. Clone chanakya:
   ```bash
   git clone https://github.com/sanchaymittal/chanakya
   cd chanakya && npm install && npm run build
   ```

2. Symlink (or copy) skills into OpenCode's skills root:
   ```bash
   mkdir -p ~/.config/opencode/skills/chanakya
   ln -s "$(pwd)/skills/chanakya" ~/.config/opencode/skills/chanakya/chanakya
   ln -s "$(pwd)/skills/session-handover" ~/.config/opencode/skills/chanakya/session-handover
   ```

3. Register chanakya in `~/.config/opencode/opencode.json`:
   ```json
   {
     "mcp": {
       "chanakya": {
         "type": "local",
         "command": ["node", "/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
       }
     },
     "instructions": ["AGENTS.md"]
   }
   ```

4. Copy chanakya's `AGENTS.md` (or `skills/chanakya/SKILL.md`) into the project root where OpenCode runs.

5. Verify:
   ```bash
   opencode run "list chanakya tools"
   ```
   Expected: model lists `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`.

## Sub-agent mode

OpenCode also works as a chanakya sub-agent (the inverse direction). See `src/agents/opencode-agent.ts` for the adapter; no extra config needed.
