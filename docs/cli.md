# CLI Reference

## `chanakya run <intent>`

Execute a single intent. Spawns one agent in an isolated worktree.

```bash
chanakya run "add pagination to GET /api/posts"
chanakya run "fix the null pointer in UserService.getById" --skip-review
chanakya run "migrate auth tokens to httpOnly cookies" --agent gemini
chanakya run "refactor payment module" --agent antigravity
```

**Options:**

| Flag | Type | Default | Description |
|------|------|---------|-------------|
| `--skip-review` | bool | false | Skip review phase after execution |
| `--agent` | string | auto | Agent: `gemini`, `antigravity`, `opencode`, `auto`. `claude-code` is currently unsupported — see below. |
| `--model` | string | — | Override model for selected agent |

### `--agent claude-code` — stdio MCP transport

`chanakya run --agent claude-code` uses Claude CLI as a sub-agent via a stdio MCP transport.

**How it works:** The harness spawns `subagent-mcp-stdio.js` as a child process. Claude CLI connects to this process via stdio (not HTTP), so the StreamableHTTPServerTransport silently-fails issue in Claude CLI 2.1.x is bypassed entirely. Context (runId, taskId, sandboxRoot) is passed via `CHANAKYA_*` environment variables.

**Requirements:** `claude` must be on PATH (`claude --version` returns successfully). `available()` returns `false` if the binary is missing.

**Output:**
- Run ID (use for `status`, `tokens`, `replay`)
- Final state
- Status: `success`, `failure`, `partial`
- Summary from agent
- Diff (if changes made)

---

## `chanakya run-parallel [intents...]`

Spawn multiple agents concurrently, one per intent. Uses `Promise.allSettled` — all run simultaneously, results printed after all settle.

```bash
chanakya run-parallel \
  "add rate limiting to POST /api/auth" \
  "write tests for TokenService" \
  "update env var docs in README"
```

**Options:**

| Flag | Type | Default | Description |
|------|------|---------|-------------|
| `--agent` | string | auto | Agent type for all spawned runs |

Each intent gets an independent run ID, sandbox, and token record.

---

## `chanakya status [run-id]`

Without a run ID: list all runs with truncated intent, state, and date.

```bash
chanakya status
```

```
All Runs (3):
  completed a1b2c3d4 — fix the auth token expiry bug [2026-04-15]
  executing b5e6f7a8 — add rate limiting to /api/auth [2026-04-14]
  failed    c9d0e1f2 — refactor legacy payment module  [2026-04-13]
```

With a run ID: show full detail — state, intent, tasks, and token summary.

```bash
chanakya status a1b2c3d4-...
```

```
Run: a1b2c3d4-...
  State:   completed
  Intent:  fix the auth token expiry bug in src/middleware/auth.ts
  Created: 2026-04-15T10:23:45.000Z
  Updated: 2026-04-15T10:24:12.000Z

  Tasks (1):
    ✓ [a1b2c3d4] implementer — completed

  Tokens: 12,450 in / 1,832 out / 4,200 cached  (gemini-agent ×1)
```

---

## `chanakya tokens <run-id>`

Detailed token breakdown for a run. Shows one row per `report_tokens` call — useful for multi-task runs or debugging token spikes.

```bash
chanakya tokens a1b2c3d4-...
```

```
Token usage — run a1b2c3d4-...
────────────────────────────────────────────────────────────────────────
task               source               in        out       cached
────────────────────────────────────────────────────────────────────────
(harness)          gemini-agent         12,450    1,832     4,200
────────────────────────────────────────────────────────────────────────
TOTAL                                   12,450    1,832     4,200
```

`(harness)` = tokens captured from harness-level parsing rather than an explicit `report_tokens` tool call.

---

## `chanakya replay <run-id>`

Print the raw event log for a run in chronological order. Each line is a JSON event with type and payload.

```bash
chanakya replay a1b2c3d4-...
```

Events include:
- `run:created` — intent captured
- `state:executing` — state transitions
- `agent_started` — agent process spawned, MCP URL
- `tool_call` — agent called a tool
- `tool_result` — tool returned output
- `run:error` — exception detail

Useful for: debugging stuck runs, auditing what the agent did, verifying tool call order.

---

## `chanakya serve`

Start Chanakya as an MCP server. Host agents (Claude Code, etc.) can call Chanakya's orchestration tools directly.

```bash
chanakya serve --stdio
```

Add to `~/.claude/settings.json`:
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

**Options:**

| Flag | Description |
|------|-------------|
| `--stdio` | Use stdio transport (required for Claude Code / most MCP clients) |

See [MCP Server](./mcp-server.md) for the full tool reference.

---

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CHANAKYA_DB_PATH` | `.chanakya/db/chanakya.db` | Override SQLite database path |
