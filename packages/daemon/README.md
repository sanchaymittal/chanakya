# cnk — cross-provider subagent relay

Daemon + thin CLI that lets any parent coding agent spawn another coding-agent
adapter as an ephemeral subagent using that provider's own subscription auth,
with provider-specific model selection, push-notify on terminal events, and
optional cursor-streamed events back to the parent.

For the launch-level overview, start with the root
[`README.md`](../../README.md). This file is the daemon/product reference.
Adapter defaults and effort routing live in
[`packages/adapters/src/adapters/catalog.ts`](../adapters/src/adapters/catalog.ts);
the generated table is in [`docs/model-catalog.md`](../../docs/model-catalog.md).

## Architecture

- **Daemon** — long-running supervisor. Owns the subagent process tree,
  adapter event streams (`~/.cnk/subagents/<id>.jsonl`), CloudEvents terminal
  logs (`~/.cnk/events/<subject>.jsonl`), 4-JSONL append-only control-plane
  stores, and notification dispatch.
- **CLI** — `cnk <subcommand>` opens a UDS connection to the daemon and
  speaks JSON-RPC. Auto-spawns the daemon on first call.
- **TUI** — `cnk`, `cnk tui`, and compatibility alias `cnkcli` open the
  integrated OpenTUI interface. It uses the same daemon RPC surface as the
  CLI and MCP shim.
- **MCP shim** — `cnk serve` exposes the same surface over stdio MCP for
  parent agents that prefer that transport (Claude Code, etc.). Thin proxy;
  every call hits the same daemon.

Sockets and state live under `~/.cnk/` (`cnkd.sock`, `cnkd.json`,
`cnkd.lock.d/`, `subs.jsonl`, `pids.jsonl`, `sub-seqs.jsonl`,
`subject-seqs.jsonl`, `subagents/`, `events/`). Adapter event streams used by
`cnk tail`, `cnk usage`, and the TUI LiveTail live under `subagents/`.

### Storage layout

```
~/.cnk/
├── cnkd.json                  # daemon PID + port registry
├── cnkd.sock                  # UDS socket
├── cnkd.lock.d/               # atomic-mkdir singleton lock
│   └── pid                    # owning daemon PID
├── subs.jsonl                 # subscription registry mutations
├── subs.snap.json             # subs projection snapshot
├── pids.jsonl                 # active-pid registry mutations
├── pids.snap.json
├── sub-seqs.jsonl             # per-subscription sequence counters
├── sub-seqs.snap.json
├── subject-seqs.jsonl         # per-subject sequence counters
├── subject-seqs.snap.json
├── subagents/
│   └── <id>.jsonl             # adapter event stream
└── events/
    └── <subject>.jsonl        # per-subagent CloudEvents log (CEEnvelope per line)
```

All files are created with mode `0o600`; `~/.cnk/` itself is `0o700`.
Signing keys are base64-encoded inside `subs.jsonl` records — no sidecar
key files.

### Concurrency and singleton lock

The daemon acquires a singleton lock via `fs.mkdir(cnkd.lock.d/, {recursive:false})`
before writing to any control-plane file. If the lockdir already exists, the
daemon reads the `pid` file inside it, checks whether that process is alive
(`kill(0, pid)`), and either yields or heals the stale lock and retries once.
This is cross-runtime safe (Node ≥ 20 and Bun ≥ 1.3 both honour POSIX mkdir
atomicity).

### Upgrade / migration note

The old SQLite control plane is gone. Fresh boots now initialise the JSONL
stores under `~/.cnk/`, and the daemon heals any stale lock or registry files
from prior runs.

## Runtime requirements

- **Bun ≥ 1.3** — the daemon runs under Bun. `@opentui/core` native FFI and
  Bun-native `fdatasync` / atomic `mkdir` are used throughout. No
  `better-sqlite3` or `proper-lockfile` dependencies.
- **Node ≥ 20** — used for the published `cnk` CLI wrapper. The wrapper checks
  that Bun is available, then launches the Bun CLI entrypoint. The daemon
  process itself is spawned under Bun.

When a client auto-starts the daemon, cnk preserves the caller's `PATH` and
adds common user CLI locations (`~/.bun/bin`, `~/.local/bin`,
`/opt/homebrew/bin`, `/usr/local/bin`, and the current runtime's bin dir).
Set `CNK_EXTRA_PATH` to a path-delimited list when provider CLIs live
elsewhere; cnk consumes it during daemon boot and appends those entries to the
daemon `PATH` before launching adapter subprocesses.

## Install

```bash
npm install -g @sanchaymittal/cnk
cnk --help
```

Source checkout:

```bash
npm install
npm run build
npm link --workspace @sanchaymittal/cnk
```

## Quickstart — CLI (recommended)

For an interactive terminal session, run `cnk` to open the TUI. For scripts
and agent harnesses, use the subcommands below. `cnk run` is sync — block until terminal,
print the CE envelope on stdout, exit with a status code derived from the
terminal kind. Modeled on `gh pr view`: one command, no temp-file plumbing
exposed to the caller.

```bash
# Single-command sync — blocks until done, prints CE envelope JSON, exit 0
cnk run --agent codex --model gpt-5.5 'Review this diff for correctness regressions. Findings first.'

# Just the summary string (data.summary)
cnk run --agent codex --model gpt-5.5 --format summary 'Review this README for launch clarity. Return top fixes.'

# Summary + trailing newline
cnk run --agent codex --model gpt-5.5 --format text 'Review this README for launch clarity. Return top fixes.'
```

Exit codes: `0` done, `1` error, `124` timeout, `130` cancelled (SIGINT),
`2` invalid input.

`cnk run` blocks via OS-level push (`fs.watch` → kqueue/inotify) — no
polling, ~zero CPU and zero tokens during the subagent run. `--timeout <ms>`
is opt-in (no default — wait forever). Cancel via SIGINT or wrap in shell
`timeout(1)` if a hard bound is needed.

**For AI orchestrator / harness callers**: prefer `--format summary` — the
exit code carries the terminal kind, and stdout becomes a short string
(typically ~5-50 tokens) instead of the full ~500-token CE envelope. The
default `--format json` is for human/scripting use where you want the full
envelope.

For async / fan-out use `cnk dispatch` (returns `{subagentId}` immediately,
caller registers a notify target):

```bash
# Push-on-terminal via exec (true push, CE envelope on stdin)
OUT=$(mktemp -t cnk-out.jsonl)
cnk dispatch \
  --intent 'long-running task' \
  --agent claude-code \
  --notify-exec /bin/sh \
  --notify-exec-args "[\"-c\",\"cat >> $OUT\"]"
# → {"subagentId":"<uuid>"}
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
cnk transcript <subagentId>    # readable full-stream transcript
cnk status                     # last 20 live runs
```

`cnk run --format transcript ...` is the sync form when you want the same
full-stream transcript immediately after terminal. Use `--format summary` for
cheap orchestration handoffs; use `transcript` when judging result quality,
debugging adapter behavior, or comparing providers.

Persistent subscriptions (vs the per-dispatch `--notify-*` flags above):

```bash
cnk sub create --kind file --path /abs/inbox.jsonl --filter '<event-type>'
cnk sub create --kind exec --cmd /usr/bin/true --args '["-c","cat >> /tmp/out.json"]' --filter '<event-type>'
cnk sub list
cnk sub delete --subId <subId>
cnk sub ping --subId <subId>
```

Daemon lifecycle is normally automatic, but exposed:

```bash
cnk daemon start [--detach]
cnk daemon status
cnk daemon stop
```

`--input-json '<full payload>'` on `cnk dispatch` is an escape hatch that
bypasses individual flags — useful from scripts that already serialize.

`--skills-json` / MCP `skills` carries a compact skill manifest for
adapter-native access and terminal metadata. The daemon does not prefeed skill
content or manifest text into the child prompt; each adapter must deliberately
support provider-native skill access.

Same-provider routing is available through `--parent-agent <name>` and
`--route-preference auto|relay|native`. `auto` is the default; `relay`
forces the generic path for parity checks; `native` is currently codex-only
and requires the parent agent to match.

## Autonomous cnk-via-cnk smoke

If you want to verify that `cnk` can launch real subagents from `cnk` itself,
run the live smoke matrix:

```bash
cd packages/daemon
npm run smoke:autonomous
```

What it does:

- creates a temporary git worktree for adapters that require one
- launches real `cnk run` calls at multiple effort tiers
- uses effort-based routing instead of pinning a model directly
- verifies the subagent actually wrote the requested file
- records which adapter won each complexity tier and which adapters failed
- records terminal burn data (`wallMs`, token totals, estimated cost when the
  adapter emits it) so cnk-vs-direct comparisons use time, cost, and result
  success instead of vibes

Default routing policy in the script:

- `low` → `gemini`
- `medium` → `gemini`
- `high` → `antigravity`, fallback `codex`, fallback `gemini`
- `xhigh` → `antigravity`, fallback `codex`, fallback `gemini`
- `max` → `antigravity`, fallback `codex`

The script prints JSON so an orchestrator can consume it directly. A non-zero
exit means at least one requested complexity tier had no working adapter route.

### cnk vs direct provider CLI

cnk adds value when you need lifecycle supervision, push terminal delivery,
cross-provider routing, uniform transcripts, and comparable telemetry across
adapters. A direct provider CLI can be better for a one-off interactive session
where that provider already has the exact UX you want and no parent harness
needs to track the run.

For Gemini specifically, the adapter intentionally wraps the public
`gemini --output-format stream-json` headless surface. That means direct CLI
and cnk use the same provider-side agent behavior; cnk's advantage is the
normalized daemon contract, transcript storage under `~/.cnk/subagents/`, and
session-level usage harvesting. It does not remove Gemini CLI's own startup
prompt/autoload overhead.

## Quickstart — MCP shim

For parent agents speaking MCP (Claude Code), wire `cnk serve` as a stdio
MCP server. The shim proxies into the running daemon (auto-spawning if
absent).

```jsonc
// ~/.claude.json
{
  "mcpServers": {
    "cnk": {
      "command": "cnk",
      "args": ["serve"],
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

cnk supports `aider`, `amp`, `antigravity`, `auggie`, `claude-code`, `codex`,
`cursor`, `gemini`, `goose`, `opencode`, `openhands`, `qwen`, and a `mock`
adapter for tests. Add a new agent by dropping a file into
`packages/adapters/src/adapters/` and registering it in
`packages/adapters/src/adapters/index.ts`.

The model catalog is the single source of truth for adapter default models,
effort routing, and manual-only model pins. Update
`packages/adapters/src/adapters/catalog.ts` first, then regenerate
[`docs/model-catalog.md`](../../docs/model-catalog.md). The catalog tests fail
if the checked-in docs table drifts.

Auth: each adapter reads its provider's home dir.

- `aider` → user-configured Aider model/API settings; cnk passes
  `--no-auto-commits --no-dirty-commits`
- `amp` → Amp login or `AMP_API_KEY`; cnk uses execute mode
- `auggie` → Augment/Auggie login or `AUGMENT_SESSION_AUTH`; cnk uses quiet
  print mode
- `claude-code` → OAuth subscription via `~/.claude/`
- `codex` → ChatGPT-tier subscription via `~/.codex/config.toml` OR
  `OPENAI_API_KEY` env
- `cursor` → Cursor Agent login or `CURSOR_API_KEY`; cnk uses print mode with
  `--output-format stream-json`
- `gemini` → free-OAuth via `~/.gemini/oauth_creds.json` OR `GEMINI_API_KEY`
- `goose` → Goose provider/model settings; cnk uses `goose run --no-session`
- `qwen` → Qwen Code `qwen auth` / API-key configuration; cnk uses headless
  `stream-json` with partial messages enabled
- `openhands` → OpenHands settings or `LLM_*` environment; cnk uses headless
  mode
- `opencode` / `antigravity` → respective provider home dirs

cnk itself never holds an API key.

### Local adapter readiness snapshot

Last probed: 2026-05-31 with a default-route `cnk run --agent <adapter>
--cwd <temp-git-repo> --timeout 120000 --format json` smoke prompt after
daemon `PATH` enrichment. This is an environment snapshot, not a provider
guarantee. `Working` means the adapter reached terminal `done`; `env blocked`
means the local daemon could not start the provider CLI; `auth blocked` means
the adapter started far enough to report provider authentication failure.

| Adapter | Default route/model | 2026-05-31 status | Probe result |
|---|---|---:|---|
| `aider` | `configured` | env blocked | `aider` executable not found in `$PATH` |
| `amp` | `configured` | env blocked | `amp` executable not found in `$PATH` |
| `antigravity` | `antigravity-gemini-3.5-flash-medium` | Working | returned `CNK_ADAPTER_SMOKE_OK` |
| `auggie` | `configured` | env blocked | `auggie` executable not found in `$PATH` |
| `claude-code` | `claude-sonnet-4-6` | auth blocked | `authentication_failed` |
| `codex` | `gpt-5.5` | Working | returned `CNK_ADAPTER_SMOKE_OK` |
| `cursor` | `auto` | env blocked | `cursor-agent` executable not found in `$PATH` |
| `gemini` | `gemini-2.5-flash` | Working | returned `CNK_ADAPTER_SMOKE_OK` |
| `goose` | `configured` | env blocked | `goose` executable not found in `$PATH` |
| `mock` | synthetic test adapter | Working | returned `mock done` |
| `opencode` | `opencode/nemotron-3-super-free` | Working | returned `CNK_ADAPTER_SMOKE_OK` |
| `openhands` | `configured` | env blocked | `openhands` executable not found in `$PATH` |
| `qwen` | `qwen3-coder-plus` | env blocked | `qwen` executable not found in `$PATH` |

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
exposes a custom `instructions:` field that would replace the default sysprompt
and allow the adapter to suppress the overhead entirely.
