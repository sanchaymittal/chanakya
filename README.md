# chanakya

An agentic OS for coding agents. One process tree where any parent agent
can spawn any other agent in its own SDK, with shared event semantics,
push-notify, and provider-native auth.

> **Current offering: `cnk/`** — cross-provider subagent relay (daemon +
> thin CLI + MCP shim). The legacy `chanakya run` orchestrator under
> `src/` is being phased out in favor of cnk. New work belongs in `cnk/`.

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
cd cnk
npm install
npm run build

# Notify-first dispatch — daemon writes terminal CE to inbox on completion.
cnk dispatch \
  --intent 'print Hello, World! and exit' \
  --agent claude-code \
  --model claude-sonnet-4-6 \
  --notify-file /tmp/cnk-inbox/done.json
# → {"subagentId":"<uuid>"}
```

Other CLI subcommands: `cnk tail`, `cnk cancel`, `cnk usage --runId`,
`cnk status`, `cnk sub create|delete|list|ping`,
`cnk daemon start|stop|status`. See [`cnk/README.md`](./cnk/README.md) for
the full surface, MCP shim wiring (Claude Code etc.), and adapter notes.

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
worktrees, Phoenix observability) lives under `src/` and is still
installable as `@sanchaymittal/chanakya`, but is **decommissioned for new
work**. Skill and harness conventions tied to it are documented in
[`AGENTS.md`](./AGENTS.md) for history. If you have an existing
deployment, it keeps working; new integrations should target `cnk/`.

---

## Repo layout

```
cnk/         — active product: daemon + CLI + MCP shim + adapters
src/         — legacy chanakya orchestrator (decommissioned)
docs/        — architecture, MCP, observability, per-host wiring
tools/       — auxiliary CLIs (e.g. cnk-notify dispatch helper)
skills/      — agent behavior contracts (most legacy)
```

---

## Contributing

```bash
git clone https://github.com/sanchaymittal/chanakya
cd chanakya
npm install
npm run build
npm test
# cnk has its own tree:
cd cnk && npm install && npm test
```

See [`AGENTS.md`](./AGENTS.md) for harness conventions and
[`cnk/README.md`](./cnk/README.md) for cnk specifics.

---

## Docs

- [`cnk/README.md`](./cnk/README.md) — current product
- [`docs/architecture.md`](./docs/architecture.md)
- [`docs/mcp-server.md`](./docs/mcp-server.md)
- [`docs/cli.md`](./docs/cli.md)
- [`docs/observability.md`](./docs/observability.md)
- [`docs/adding-an-agent.md`](./docs/adding-an-agent.md)

---

ISC License
