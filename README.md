# chanakya

An agentic OS for coding agents. One process tree where any parent agent
can spawn any other agent in its own SDK, with shared event semantics,
push-notify, and provider-native auth.

> **Current offering: `packages/daemon/`** — cross-provider subagent relay
> (daemon + thin CLI + MCP shim). The legacy `chanakya run` orchestrator
> has been removed; reachable via `git log --all`. All new work lives
> under `packages/`.

---

## What it is

A coding-agent doesn't run in isolation any more. You want a Claude Code
session to fan work out to a Gemini free-tier subagent. You want a Codex
loop to call into OpenCode for the parts Codex is bad at. You want a CI
job to dispatch any of them and get a structured event back when the work
is done.

chanakya is the substrate that makes this uniform:

- **One daemon** owns the process tree, JSONL event log, SQLite state,
  and notification dispatch.
- **One event protocol** (CloudEvents-shaped, `dev.cnk.subagent.*`) so
  every adapter speaks the same wire format.
- **Two doors, same surface** — a CLI (`cnk <subcmd>`) for shells, CI,
  and non-MCP agents, and an MCP shim (`cnk serve`) for MCP-native
  parents like Claude Code. Both proxy into the same daemon.
- **Provider-native auth** — each adapter reads its own provider's home
  dir (`~/.claude/`, `~/.codex/`, `~/.gemini/`, …). chanakya holds no
  API keys.
- **Notify-default** — register a file or exec callback per dispatch;
  the daemon pushes a terminal CE envelope when the subagent finishes.
  No polling unless you want it.

Adapters today: `claude-code`, `codex`, `gemini`, `opencode`,
`antigravity`, plus a `mock` adapter for tests.

---

## Quickstart (cnk)

```bash
npm install            # installs all workspace packages
npm run build          # builds packages/daemon + packages/notify

# Sync — blocks until terminal, prints CE envelope, exit code per terminal kind.
cnk run --agent claude-code 'print Hello, World! and exit'
# → full CE envelope JSON on stdout; exit 0 done, 1 error, 124 timeout, 130 cancelled

# For AI orchestrator / harness callers — short summary, exit code carries terminal kind.
cnk run --agent claude-code --format summary 'print Hello, World!'
# → "Hello, World!"
```

Async / fan-out: `cnk dispatch` returns `{subagentId}` immediately and
takes a `--notify-exec` or `--notify-file` push target. Other CLI
subcommands: `cnk tail` (debug-only), `cnk cancel`, `cnk usage --runId`,
`cnk status`, `cnk sub create|delete|list|ping`,
`cnk daemon start|stop|status`. See
[`packages/daemon/README.md`](./packages/daemon/README.md) for the full surface,
MCP shim wiring (Claude Code etc.), and adapter notes.

---

## Companion tools

Two read-and-drive consumers of the daemon ship alongside `cnk`. Both
are independent npm workspaces; pick whichever suits your terminal.

- **`packages/daemon-statusline/`** — single-line `statusLine.command`
  integration for Claude Code. Renders live activity inline at the
  bottom of the CC chrome (e.g. `⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭`).
  Read-only; no daemon RPC. CC-only in v1 — Codex, Gemini, OpenCode have
  no shipped command-backed statusline primitive yet.
- **`packages/tui/`** — interactive OpenTUI TUI; `k9s`-for-cnk. Persistent
  shell with bottom-anchored composer, bounded inline LiveTail of the
  selected subagent's events, 2-row statusline, modal AgentPicker (Tab
  to open), and slash commands (`/codingagent`, `/dispatch`, `/cancel`,
  `/help`, `/quit`). Read+write client of the daemon; auto-spawns it on
  launch. Provider-agnostic — works regardless of which harness you
  started in. **Requires Bun ≥1.3.0** (`@opentui/core` ships native Zig
  bindings via FFI; install with `curl -fsSL https://bun.sh/install | bash`).
  See [`packages/tui/README.md`](./packages/tui/README.md).

Install either via `npm link` from the package directory after
`npm run build`.

---

## Why two doors

Same daemon, same semantics, different ergonomics:

| Consumer | Use |
|---|---|
| Claude Code or other MCP-native parent agent | MCP shim (`mcp__cnk__*`) — native tool calls, no subprocess hop |
| Shell, CI, cron, scripts | CLI subcommands — pipeable, scriptable, exit codes |
| Other coding agents (Gemini CLI, Codex CLI, OpenCode subagents) | CLI — lingua franca for non-MCP-native callers |
| Debugging (`ps`, `strace`, `lsof`) | CLI |

Behavior parity is enforced. Don't pick by capability; pick by who's
calling.

---

## Legacy: `chanakya run`

The earlier orchestrator (`chanakya run "intent"`,
`chanakya run-parallel`, scorer-based agent selection, per-task
worktrees, Phoenix observability) has been removed from `main`. It was
never published to npm. Source is reachable via `git log --all` if a
historical reference is needed; nothing in `main` depends on it. New
integrations target `packages/daemon/`.

---

## Repo layout

```
packages/
  cnk/             — current product: daemon + CLI + MCP shim + adapters
  notify/          — kind=exec subscriber transport helper (cnk-notify CLI)
  cnk-statusline/  — single-line CC statusline integration (read-only)
  cnkcli/          — interactive OpenTUI TUI (k9s-for-cnk, Bun runtime)
docs/              — cnk-related specs + design docs (under docs/superpowers/)
skills/            — utility skills (caveman/, cavecrew/, compress/)
```

Built from npm workspaces; see `packages/`.

---

## Contributing

```bash
git clone https://github.com/sanchaymittal/chanakya
cd chanakya
npm install            # workspace install — fetches deps for all packages
npm run build          # builds every package in packages/
npm test               # runs every package's test suite
```

See [`AGENTS.md`](./AGENTS.md) for repo conventions and
[`packages/daemon/README.md`](./packages/daemon/README.md) for cnk specifics.

---

## Docs

- [`packages/daemon/README.md`](./packages/daemon/README.md) — current product
- [`packages/daemon-statusline/README.md`](./packages/daemon-statusline/README.md) — CC statusline plugin
- [`packages/tui/README.md`](./packages/tui/README.md) — interactive TUI
- [`docs/superpowers/specs/`](./docs/superpowers/specs/) — design docs
- [`docs/superpowers/plans/`](./docs/superpowers/plans/) — implementation plans

---

ISC License
