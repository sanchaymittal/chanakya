# cnk — cross-provider subagent relay

Daemon + thin CLI that lets any parent coding-agent spawn a subagent in any
other coding-agent's SDK using that agent's own subscription auth, with
push-notify on terminal events and optional cursor-streamed events back to the
parent.

> Lives alongside the legacy chanakya tree at the repo root. Will replace
> `src/` once validated.

## Architecture

- **Daemon** — long-running supervisor. Owns the subagent process tree,
  JSONL event log (`~/.cnk/subagents/<id>.jsonl`), SQLite state, and
  notification dispatch.
- **CLI** — `cnk <subcommand>` opens a UDS connection to the daemon and
  speaks JSON-RPC. Auto-spawns the daemon on first call.
- **MCP shim** — `cnk serve` exposes the same surface over stdio MCP for
  parent agents that prefer that transport (Claude Code, etc.). Thin proxy;
  every call hits the same daemon.

Sockets and state live under `~/.cnk/` (`cnkd.sock`, `cnkd.json`,
`subagents/`, `runs.db`).

## Install

```bash
cd cnk
npm install
npm run build
npm test
```

## Quickstart — CLI (recommended)

The CLI is the primary surface. Notify is the default integration pattern:
the parent registers a callback (file or exec), dispatches, and the daemon
pushes a terminal CE envelope when the subagent finishes. No polling.

```bash
# Fire and forget. Daemon spawns handler with CE envelope on stdin (true push).
# Single-command shell recipe via --notify-exec-args (JSON array):
OUT=$(mktemp -t cnk-out.jsonl)
cnk dispatch \
  --intent 'print Hello, World! and exit' \
  --agent claude-code \
  --model claude-sonnet-4-6 \
  --notify-exec /bin/sh \
  --notify-exec-args "[\"-c\",\"cat >> $OUT\"]"
# → {"subagentId":"<uuid>"}
# Then: until [ -s "$OUT" ]; do sleep 1; done; cat "$OUT"
```

`--notify-exec <cmd>` runs `cmd` directly (no shell). Pass `--notify-exec-args
'<json-array>'` for arguments — daemon spawns `cmd` with those argv, CE
envelope on stdin, env vars `CNK_SUBAGENT_ID`, `CNK_EVENT_TYPE`, `CNK_SEQUENCE`.

`--notify-file <path>` is the other shape: the daemon appends the CE envelope
to `<path>` (NDJSON) on terminal — consumer poll-detects (`until [ -s ]; cat`).
Prefer exec for true push (process wakes on the event); use file for ad-hoc
shell where you don't need argv control.

To stream events instead of (or in addition to) notify:

```bash
cnk tail <subagentId>          # blocks, prints JSONL until terminal
cnk cancel <subagentId>        # writes terminal error event
cnk usage --runId <subagentId> # token / cost rollup
cnk status                     # last 20 live runs
```

Persistent subscriptions (vs the per-dispatch `--notify-*` flags above):

```bash
cnk sub create --kind file --path /abs/inbox.jsonl --filter '<event-type>'
cnk sub list
cnk sub delete --id <subId>
cnk sub ping --id <subId>
```

Daemon lifecycle is normally automatic, but exposed:

```bash
cnk daemon start [--detach]
cnk daemon status
cnk daemon stop
```

`--input-json '<full payload>'` on `cnk dispatch` is an escape hatch that
bypasses individual flags — useful from scripts that already serialize.

## Quickstart — MCP shim

For parent agents speaking MCP (Claude Code), wire `cnk serve` as a stdio
MCP server. The shim proxies into the running daemon (auto-spawning if
absent).

```jsonc
// ~/.claude.json
{
  "mcpServers": {
    "cnk": {
      "command": "node",
      "args": ["/absolute/path/to/cnk/dist/cli.js", "serve"],
      "env": {}
    }
  }
}
```

Tools surfaced over MCP: `mcp__cnk__dispatch`, `mcp__cnk__tail`,
`mcp__cnk__cancel`, `mcp__cnk__subscribe`, `mcp__cnk__unsubscribe`,
`mcp__cnk__list_subscriptions`, `mcp__cnk__sub_ping`,
`mcp__cnk__rotate_signing_key`. `dispatch` accepts an inline `notify[]`
array (`{kind: 'file'|'exec', path|cmd, args?}`) so MCP callers get the
same push-notify pattern without a separate subscribe call.

## Adapters

MVP supports `claude-code`, `codex`, `gemini`, `opencode`, `antigravity`,
and a `mock` adapter for tests. Add a new agent by dropping a file into
`src/adapters/` and registering it in `src/adapters/index.ts`.

Auth: each adapter reads its provider's home dir.

- `claude-code` → OAuth subscription via `~/.claude/`
- `codex` → ChatGPT-tier subscription via `~/.codex/config.toml` OR
  `OPENAI_API_KEY` env
- `gemini` → free-OAuth via `~/.gemini/oauth_creds.json` OR `GEMINI_API_KEY`
- `opencode` / `antigravity` → respective provider home dirs

cnk itself never holds an API key.

## What's intentionally NOT here

No state machine, no DAG, no per-task git worktree, no decision cache, no
scoring, no PR creation, no observability adapters, no retry loop. Caller
pins agent + model. Caller decides retry policy. Caller commits + opens
PRs themselves.

## Adapter notes

### Gemini adapter — known limitation

The gemini adapter wraps the `gemini` CLI binary (`--output-format
stream-json`), which is Google's documented programmatic interface. The
CLI applies a default system prompt and autoloads `~/.gemini/gemini.md` on
every run, costing ~20K input tokens before the user prompt. The adapter
cannot suppress this overhead without leaving the documented public
surface.

User workaround: write an empty `~/.gemini/gemini.md` to drop ~4-5K of the
overhead. The CLI default sysprompt remains.

Structural fix: pending publication of `@google/gemini-cli-sdk` (currently
source-only at github.com/google-gemini/gemini-cli `packages/sdk/`), which
exposes a custom `instructions:` field that replaces the default
sysprompt. See
`docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md`
§12 for the future migration path.
