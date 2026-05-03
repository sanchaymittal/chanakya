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
| `--agent` | string | auto | Agent: `gemini`, `claude-code`, `antigravity`, `opencode`, `auto`. See `--agent claude-code` below for transport details. |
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

## `chanakya spawn-agent <name> <prompt>`

Single-agent dispatch with optional system-prompt resolution from a multi-source template loader. Thin wrapper over `dispatchOneTask` — initializes its own run row and emits Claude-Code-style hierarchical streaming output (`⏺` parent / `⎿` child / `… +N tool uses` collapse).

```bash
# Trivial dispatch — no template, raw prompt
chanakya spawn-agent test "echo hello world" --agent claude-code --publish-mode none

# Use a project-local subagent template (.claude/agents/coder.md frontmatter + body)
chanakya spawn-agent coder "implement pagination on /api/posts"

# Inline system prompt — skips template lookup
chanakya spawn-agent free "print hello" --system "You are a terse echo bot."

# Reviewer style — colored BLOCKER/NIT/FINDING prefixes when output is a TTY
chanakya spawn-agent reviewer "review PR https://github.com/...  / 99" --type reviewing

# Machine-readable output (suppresses streaming, prints one JSON line)
chanakya spawn-agent test "intent" --json
```

**Options:**

| Flag | Type | Default | Description |
|------|------|---------|-------------|
| `--system <text>` | string | (none) | Raw system prompt — skips template lookup |
| `--model <name>` | string | (auto) | Exact model ID override (no aliases in v1) |
| `--agent <name>` | string | `claude-code` | Backend: `claude-code`, `gemini`, `antigravity`, `opencode` |
| `--type <category>` | enum | `coding` | Intent category — `coding`/`reasoning`/`reviewing`/`text`/`image` |
| `--publish-mode <mode>` | enum | `pr` | `pr` opens a PR; `none` skips commit/push (validation runs). Auto-flips to `none` for `--type reviewing`. |
| `--json` | bool | false | Machine-readable output (suppresses streaming) |

### Template discovery

Template files are markdown with YAML frontmatter:

```markdown
---
name: coder
description: Implement features end-to-end
model: claude-sonnet-4-6
tools: Bash, Edit, Read
---
You are an expert software engineer. Follow TDD discipline.
```

Default search order:

1. `./.claude/agents/<name>.md` (project, cwd-relative)
2. `~/.claude/agents/<name>.md` (user)

Override via `~/.chanakya/subagent-paths.json`:

```json
{ "paths": ["./prompts/{name}.md", "/etc/chanakya/agents/{name}.md"] }
```

`{name}` is interpolated. Override paths prepend the defaults; missing/malformed JSON falls back silently to defaults.

If no template is found, the prompt is dispatched as the raw intent (no system prompt prepended).

### Streaming output (TTY only)

When stdout is a TTY and `--json` is not set, `spawn-agent` renders a Claude-Code-style hierarchical view: a parent header line for the agent dispatch (`⏺ <agent>(<intent>) <model>`), one indented child line per `tool_call` (`⎿ <Tool>(<args>)` followed by `Running…`), and a `… +N tool uses (ctrl+o to expand)` collapse summary when the visible-tool threshold (default 5) is exceeded. The final line is `(success in Xs)` or `(failed: <reason>)` derived from the `task_complete` / `task_failed` event timestamps.

When stdout is non-TTY OR `LANG`/`LC_ALL` lack UTF-8, the renderer falls back to ASCII glyphs (`>` for the parent and `--` for children). Streaming is suppressed entirely when `--json` is set or when stdout is piped (CI, file redirects, MCP stdio): piped consumers get only the final summary block (`✓ spawn-agent completed / Run ID / Status / Summary`) so the JSONL streaming output never pollutes their pipes.

The streaming renderer consumes the existing chanakya event vocabulary (`agent_started`, `tool_call`, `tool_result`, `task_complete`, `task_failed`) — no event-schema changes were introduced.

### Multi-agent compatibility

Smoked 2026-05-04 against the trivial echo-task brief: `"Print exactly the text: hello world. Then call task_complete with summary done."` `--publish-mode none`. Each smoke ran via `node dist/cli/index.js spawn-agent ...` with stdout redirected to a logfile (so the stream renderer was suppressed and only the final-summary path was exercised):

| Backend | Status | Notes |
|---------|--------|-------|
| `claude-code` | ✅ green | Reference path. Worker invoked `task_complete`; final status `success`. |
| `antigravity` (`ag`) | ✅ green | Final status `success` with `Summary: max turns reached` — AG does not call `task_complete` on free-form briefs and exits via the chanakya idle/max-turns watchdog (see project memory `feedback_antigravity_no_task_complete_on_complex_brief`). |
| `opencode` | ✅ green | SDK-adapter path. Final status `success`. |
| `gemini` | ⏸ deferred | Untested in this session — Gemini free-tier quota was exhausted at smoke time. Silent quota exhaustion surfaces as `partial/0 in <10s` (see `feedback_gemini_quota`). |
| `codex` | ❌ not yet supported | Spawn-agent forwards any `--agent` value without validation; `selectAgent` then rejects unknown agents. To enable codex here, mirror the `sdkOnlyAgents` whitelist applied to `chanakya run` at `src/cli/index.ts` (which adds adapter-only agents to the validated list). |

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

## `chanakya resume <run-id>`

Resume an interrupted run from its last persisted state. Useful when a run was killed mid-execution or paused at the review checkpoint.

```bash
chanakya resume a1b2c3d4-...
chanakya resume a1b2c3d4-... --skip-review
```

| Flag | Description |
|------|-------------|
| `--skip-review` | Skip the reviewing → approved transition. |

Re-uses the original run's sandbox if still present; otherwise reconstructs from event log.

---

## `chanakya usage`

Multi-agent token spend and cost breakdown across chanakya runs.

| Mode | Trigger | Output |
|------|---------|--------|
| TUI | `chanakya usage` in an interactive terminal | Full codeburn-style dashboard (period selector, per-agent breakdown) |
| Text | `chanakya usage --last N` or non-interactive (pipe/CI) | Quick per-run text summary |
| JSON | `chanakya usage --json` | Raw `ChanakyaRunUsage[]` array to stdout |

```bash
chanakya usage             # opens TUI (interactive terminal only)
chanakya usage --last 5    # text summary: five most recent runs
chanakya usage --last 10   # text summary: ten most recent runs (explicit --last always → text)
chanakya usage --json      # machine-readable JSON
chanakya usage | head      # pipe → non-interactive → text automatically
```

Options:

| Flag | Description |
|------|-------------|
| `--last <n>` | Quick text summary of last N runs. Any explicit `--last` value suppresses the TUI. |
| `--since <Nd>` | Filter to runs started within the last N days (e.g. `--since 7d`). |
| `--period <p>` | TUI period: `today`, `7d`, `30d`, `month`, `all` (default `7d`). |
| `--json` | Dump raw JSON to stdout, one `ChanakyaRunUsage` per run. |

Shows: input / output / cached tokens × cost per attempt. Pricing table documented in `docs/observability.md`.

---

## `chanakya bench <subcommand>`

Manage the ZeroEval benchmark cache used by the `bench` scorer in the decision tree.

| Subcommand              | Purpose                                                |
|-------------------------|--------------------------------------------------------|
| `bench show <model>`    | Print cached scores for one model.                     |
| `bench categories`      | List benchmark categories used for routing.            |
| `bench clear`           | Drop the cache (re-populates from ZeroEval on next scorer run).|

---

## `chanakya select --intent <s>`

Run the decision tree without dispatching. Prints the chosen agent + model and the score breakdown that produced the choice.

```bash
chanakya select --intent "refactor the payment module"
chanakya select --intent "fix typo" --effort low --json
```

| Flag                  | Description                                                  |
|-----------------------|--------------------------------------------------------------|
| `--intent <s>`        | Required. The intent string the run would dispatch.          |
| `--effort <tier>`     | `low / medium / high / xhigh / max`. Default `medium`.       |
| `--priority <tier>`   | Override priority scorer (default `medium`).                 |
| `--json`              | Machine-readable output.                                     |

---

## `chanakya decisions <subcommand>`

Inspect or invalidate the 24h decision cache. Useful after editing `~/.chanakya/agents.d/`.

| Subcommand        | Purpose                                              |
|-------------------|------------------------------------------------------|
| `decisions list`  | Print all cached decisions with TTL remaining.       |
| `decisions clear` | Drop the cache; next run re-decides.                 |

---

## `chanakya agent <subcommand>`

Inspect the agent catalog (`AGENT_CATALOG` + drop-ins from `~/.chanakya/agents.d/`).

| Subcommand        | Purpose                                              |
|-------------------|------------------------------------------------------|
| `agent ls`        | List all known agents with availability + quota.     |
| `agent show <n>`  | Print one agent's full config.                       |

---

## `chanakya threads <run-id>`

List sub-agent threads for one run. Each thread = one `spawn_agent` call.

---

## `chanakya list-models`

Print every (agent, model) pair the catalog × drop-ins resolve to. Useful when authoring `agents.d/` files.

---

## `chanakya observe`

Stream chanakya event logs to [Arize Phoenix](https://arize.com/phoenix) as OpenInference-compliant OTel spans. See [`docs/observability.md`](./observability.md) for the full Phoenix walkthrough (start the container, configure the endpoint, custom model pricing).

```bash
chanakya observe                    # ship all .chanakya/events/*.jsonl files
chanakya observe --run-id <id>      # ship one run
```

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
