# cnk

Run any coding agent as a subagent from any other coding agent.

CNK lets Claude Code, Codex, Gemini CLI, OpenCode, Aider, Cursor Agent, and
other coding-agent CLIs call each other through one daemon, one CLI, one MCP
server, and one event stream. Use the harness you like; spend the model
subscription that fits the task.

## Why CNK

Coding-agent tools are usually locked to one model family and one runtime. That
is awkward when a task would be cheaper, faster, or higher quality in another
agent.

CNK turns those agents into ephemeral subagents:

- dispatch one bounded task to another provider;
- use that provider's native auth, memory, and subscription;
- stream normalized events and transcripts;
- get push completion through file or exec notify targets;
- keep the parent harness in control of review, retries, and commits.

Use it for cross-provider reviews, parallel investigations, implementation
slices, test generation, model comparisons, and agent-harness integrations.

## Quickstart

Local preview install:

```bash
git clone https://github.com/sanchaymittal/chanakya
cd chanakya
npm install
npm run build
cd packages/daemon && npm link
```

Runtime requirements:

- Bun >= 1.3 for the daemon and OpenTUI interface.
- Node >= 20 for the CLI wrapper and MCP shim.
- Provider CLIs/auth for whichever adapters you dispatch.

Run one subagent and return a compact result:

```bash
cnk run --agent codex --model gpt-5.5 --format summary \
  'Review this repo README for launch clarity. Return the top 5 fixes.'
```

Use effort routing from the catalog instead of pinning a model:

```bash
cnk run --agent codex --effort max --format summary \
  'Find correctness risks in this diff. Findings first.'
```

Fan out asynchronously and get pushed terminal events:

```bash
OUT="$(mktemp -t cnk-out.XXXXXX.jsonl)"
cnk dispatch \
  --agent gemini \
  --effort high \
  --intent 'Map the adapter code paths. Do not edit files.' \
  --notify-file "$OUT"
```

## Product Surfaces

| Surface | Use it for |
|---|---|
| `cnk run` | Blocking, scriptable subagent calls with useful exit codes |
| `cnk dispatch` | Async fan-out with push terminal delivery |
| `cnk` / `cnk tui` | Interactive OpenTUI interface with AgentPicker and LiveTail |
| `cnk serve` | MCP stdio shim for parent agents such as Claude Code |
| `cnk tail`, `cnk transcript`, `cnk usage` | Debugging, audit trails, and burn summaries |

All surfaces proxy into the same daemon. Pick by caller ergonomics, not by
capability.

## Adapters And Models

Adapters today: `aider`, `amp`, `antigravity`, `auggie`, `claude-code`,
`codex`, `cursor`, `gemini`, `goose`, `opencode`, `openhands`, `qwen`, plus
`mock` for tests.

The model catalog lives in
[`packages/adapters/src/adapters/catalog.ts`](./packages/adapters/src/adapters/catalog.ts).
That file is the source of truth for default models, effort routing, and
manual-only model pins. The generated table is documented in
[`docs/model-catalog.md`](./docs/model-catalog.md).

Current expert/advisor default for high-reasoning work is:

```bash
cnk run --agent codex --model gpt-5.5 --format summary '...'
```

## Architecture

CNK is daemon-first.

- The daemon owns process lifecycle, adapter event streams, CloudEvents
  terminal logs, append-only JSONL control-plane stores, and notification
  delivery.
- The CLI, MCP shim, and TUI are thin clients over the same UDS-RPC daemon.
- Adapter auth stays provider-native: `~/.claude/`, `~/.codex/`,
  `~/.gemini/`, and equivalent provider homes. CNK does not hold API keys.
- Persistent state is JSONL under `~/.cnk/`; no SQLite control plane.

For full daemon, MCP, adapter, and storage details, read
[`packages/daemon/README.md`](./packages/daemon/README.md).

## Demo Plan

Before public launch, record these assets:

- 15-second hero GIF: Codex parent dispatches a Gemini/Codex subagent and gets
  a clean summary.
- 60-75 second terminal video: fan out review/investigation tasks, show TUI
  LiveTail, terminal notification, transcript, and usage.
- 2-5 minute narrated walkthrough: install, first run, MCP wiring, and how the
  model catalog chooses routes.

The public launch checklist is in [`docs/launch.md`](./docs/launch.md).

## Repo Layout

```text
packages/
  adapters/        provider adapters and canonical model catalog
  client/          daemon client helpers
  daemon/          cnk daemon, CLI, MCP shim, and OpenTUI TUI
  event/           CloudEvents-shaped event protocol and JSONL stores
  notify/          cnk-notify exec subscriber transport
  runtime/         runtime paths, daemon lifecycle, UDS RPC, singleton lock
docs/
  model-catalog.md generated adapter/model table
  superpowers/     design specs and implementation plans
```

## Contributing

```bash
npm install
npm run build
npm test
```

See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for contribution flow,
[`SECURITY.md`](./SECURITY.md) for auth/security notes, and
[`AGENTS.md`](./AGENTS.md) for coding-agent conventions.

## Status

This repo is private until launch prep is complete. Public launch blockers are
tracked in [`docs/launch.md`](./docs/launch.md): package install, demo assets,
GitHub topics/description, release tag, and seeded issues.

ISC License.
