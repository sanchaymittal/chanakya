# Antigravity (`ag run`) harness install for Chanakya

Use `ag run` as a chanakya harness — Antigravity dispatches sub-agents via the chanakya MCP server.

## Prerequisites

- Antigravity desktop sidecar running (see https://antigravity.dev). Without it, `ag` exits 1 with "sidecar not found".
- chanakya built: `cd /path/to/chanakya && npm install && npm run build`.

## Steps

1. In any project where `ag` will act as harness, create `.ag/mcp.json`:
   ```json
   {
     "mcpServers": {
       "chanakya": {
         "transport": "stdio",
         "command": "node",
         "args": ["/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
       }
     }
   }
   ```

2. Drop chanakya's `skills/chanakya/SKILL.md` content into the project's `AGENTS.md` (ag reads `AGENTS.md`).

3. Verify:
   ```bash
   ag run "use chanakya.spawn_agent to write hello.txt"
   ```
   Expected: ag calls `start_run` then `spawn_agent`; chanakya creates a sub-agent worktree, the sub-agent writes the file, ag reports the PR URL.

## Sub-agent mode

`ag` also works as a chanakya sub-agent. See `src/agents/antigravity-cli-agent.ts` (uses HTTP MCP transport from chanakya's per-run server).

## Notes

- Stdio transport is required here (chanakya serve only speaks stdio).
- The per-run sub-agent MCP server uses HTTP — that's the inverse direction (chanakya → ag) and is configured automatically by the adapter.
