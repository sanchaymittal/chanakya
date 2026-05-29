# chanakya

An agentic OS for coding agents. CNK is a provider-agnostic aggregator for
coding-agent adapters with model selection per provider: any parent harness can
spawn another coding agent as an ephemeral subagent, using that provider's
native subscription and auth, with shared event semantics and push-notify on
completion.

> **Current offering: `packages/daemon/`** — cross-provider subagent relay
> (daemon + thin CLI + MCP shim + TUI). The legacy `chanakya run` orchestrator
> has been removed; reachable via `git log --all`. All new work lives
> under `packages/`.

---

## What it is

A coding agent should not be locked to the model family of the harness it is
running in. Claude Code, Codex, Gemini CLI, OpenCode, CI, or a shell can act as
the parent. CNK lets that parent dispatch bounded work to the best available
agent adapter and provider-specific model for the job: Gemini for routine
implementation, Antigravity for heavier synthesis, Claude/Codex/OpenCode when
those subscriptions or toolchains fit better.

The dispatched agent is intentionally ephemeral. It starts with one task, uses
its own provider-native memory/auth, emits structured events, and exits. That
makes it useful as a subagent: isolated context, clear completion boundary, and
no long-lived conversation to manage.

chanakya is the substrate that makes this uniform:

- **One daemon** owns the process tree, adapter event streams, CloudEvents
  terminal logs, append-only JSONL control-plane stores, and notification
  dispatch.
- **One event protocol** (CloudEvents-shaped, `dev.cnk.subagent.*`) so
  every adapter speaks the same wire format.
- **Two doors, same surface** — a CLI (`cnk <subcmd>`) for shells, CI,
  and non-MCP agents, and an MCP shim (`cnk serve`) for MCP-native
  parents like Claude Code. Both proxy into the same daemon.
- **Provider-native auth** — each adapter reads its own provider's home
  dir (`~/.claude/`, `~/.codex/`, `~/.gemini/`, …). chanakya holds no
  API keys.
- **Subscription-aware routing** — use the current parent harness for
  orchestration, then spend another provider's subscription/model where it is a
  better fit.
- **Notify-default** — register a file or exec callback per dispatch;
  the daemon pushes a terminal CE envelope when the subagent finishes.
  No polling unless you want it.

Adapters today: `aider`, `amp`, `antigravity`, `auggie`, `claude-code`,
`codex`, `cursor`, `gemini`, `goose`, `opencode`, `openhands`, `qwen`, plus a `mock` adapter for tests.

---

## Quickstart (cnk)

```bash
npm install            # installs all workspace packages
npm run build          # builds all workspace packages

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

## Interactive TUI

The TUI is part of the `cnk` daemon package. Running `cnk` with no args opens
the OpenTUI interface; `cnk tui` is explicit; `cnkcli` is only a compatibility
alias to the same binary.

The TUI is a provider-agnostic, read+write daemon client: bottom-anchored
composer, bounded inline LiveTail, 2-row statusline, AgentPicker (Tab), and
slash commands (`/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`).
It auto-spawns the daemon and requires Bun ≥1.3.0 because `@opentui/core`
uses native Zig FFI bindings.

Install via `npm link` from `packages/daemon` after `npm run build`.

---

## Why two doors

Same daemon, same semantics, different ergonomics:

| Consumer | Use |
|---|---|
| Claude Code or other MCP-native parent agent | MCP shim (`mcp__cnk__*`) — native tool calls, no subprocess hop |
| Human terminal sessions | TUI — `cnk`, `cnk tui`, or compatibility alias `cnkcli` |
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
  daemon/          — current product: daemon + CLI + MCP shim + TUI
  notify/          — kind=exec subscriber transport helper (cnk-notify CLI)
docs/              — cnk-related specs + design docs (under docs/superpowers/)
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
- [`docs/superpowers/specs/`](./docs/superpowers/specs/) — design docs
- [`docs/superpowers/plans/`](./docs/superpowers/plans/) — implementation plans

---

ISC License
