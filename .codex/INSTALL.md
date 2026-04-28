# Codex harness install for Chanakya

Use OpenAI Codex CLI as a chanakya harness — Codex dispatches sub-agents via the chanakya MCP server.

> **Status:** Codex *harness* mode is supported (Codex calls chanakya over stdio MCP). Codex *sub-agent* mode (chanakya dispatching Codex) is **not yet wired** — there is no `codex-agent.ts` adapter in `src/agents/`. See `docs/harness.md`.

## Prerequisites

- Codex CLI on PATH.
- chanakya built: `cd /path/to/chanakya && npm install && npm run build`.

## Register Chanakya as an MCP server

Codex reads MCP server config from `~/.codex/config.toml`. Add a `[mcp_servers.chanakya]` section:

```toml
[mcp_servers.chanakya]
command = "node"
args = ["/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
```

> If your Codex install reads MCP config from a different path or expects a different schema, follow Codex's own MCP docs — the only requirements are `command = "node"` and the same `args` array pointing at chanakya's built CLI with `serve --stdio`.

## Install the chanakya skills

The orchestrator discipline (when to dispatch vs. when not to) lives in the chanakya skills. Codex picks up skills from `~/.codex/skills/`:

```bash
mkdir -p ~/.codex/skills/chanakya
ln -s /abs/path/to/chanakya/skills/chanakya          ~/.codex/skills/chanakya/chanakya
ln -s /abs/path/to/chanakya/skills/session-handover  ~/.codex/skills/chanakya/session-handover
```

(Use `cp -r` instead of `ln -s` if you prefer copies.)

## Verify

Restart Codex, then:

```bash
codex "list chanakya tools"
```

Expected: model lists `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`.

## Notes

- Stdio transport is required: `chanakya serve` only speaks stdio.
- Chanakya's per-run sub-agent MCP server uses HTTP, but that is the inverse direction and only matters once Codex sub-agent mode is wired.
