# cnk

[![npm](https://img.shields.io/npm/v/@sanchaymittal/cnk)](https://www.npmjs.com/package/@sanchaymittal/cnk) [![license: ISC](https://img.shields.io/npm/l/@sanchaymittal/cnk)](LICENSE)

Run any coding agent as a subagent from any other coding agent.

cnk lets Claude Code, Codex, Antigravity CLI, OpenCode, Aider, Cursor Agent, and
other coding-agent CLIs call each other through one daemon, one CLI, and one event stream. Use the harness you like; spend the model
subscription that fits the task.

## Why cnk

Coding-agent tools are usually locked to one model family and one runtime. That
is awkward when a task would be cheaper, faster, or higher quality in another
agent.

cnk turns those agents into ephemeral subagents:

- dispatch one bounded task to another provider;
- use that provider's native auth, memory, and subscription;
- stream normalized events and transcripts;
- get push completion through file or exec notify targets;
- keep the parent harness in control of review, retries, and commits.

Use it for cross-provider reviews, parallel investigations, implementation
slices, test generation, model comparisons, and agent-harness integrations.

The repository is named Chanakya after the strategist. The public tool is
`cnk`: a short command for delegating bounded work to the right dedicated
agent instead of forcing every task through one subscription or model family.

## Quickstart

cnk ships as a single self-contained npm package. One global install pulls in
the daemon, CLI, TUI, and every bundled adapter — there are no
separate `@sanchaymittal/cnk-*` packages to install.

```bash
npm install -g @sanchaymittal/cnk
cnk --help
```

The `claude`, `codex`, and `opencode` adapters drive their provider through an
npm SDK; those SDKs are **optional dependencies** that install by default. For a
much smaller footprint (≈60 MB vs ≈490 MB), skip them — the CLI-based adapters
(gemini, aider, cursor, antigravity, …) need no SDK:

```bash
npm install -g @sanchaymittal/cnk --omit=optional
```

With `--omit=optional` the SDK-backed adapters report a clear error until you
reinstall without the flag.

> Or install from source (development) — the dev workspace links the same `cnk` binary:
>
> ```bash
> git clone https://github.com/sanchaymittal/chanakya && cd chanakya
> npm install && npm run build
> npm link --workspace @sanchaymittal/cnk
> ```

Runtime requirements:

- Bun >= 1.3 for the daemon and OpenTUI interface. The npm binary checks this
  and prints a setup error if Bun is missing.
- Node >= 20 for the CLI wrapper.
- Provider CLIs/auth for whichever adapters you dispatch.

Verify the install with zero credentials — the `mock` adapter needs no API keys:

```bash
cnk run --agent mock 'hello'
```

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
  --agent antigravity \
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
| `cnk tail`, `cnk transcript`, `cnk usage` | Debugging, audit trails, and burn summaries |

All surfaces proxy into the same daemon. Pick by caller ergonomics, not by
capability.

### Use cnk inside a coding agent

cnk's primary use is embedded inside another coding agent. A host agent (Claude Code, Codex, etc.) shells out to `cnk run` / `cnk dispatch` to delegate a bounded task to a subagent running on a different model or provider — a second opinion, a cross-provider review, or a parallel implementation slice — then reconciles the result. There is no MCP server to wire; cnk is just a CLI. The `cnk-subagents` skill (`.agents/skills/cnk-subagents/SKILL.md`) is the canonical guidance for when and how to delegate.

## Adapters And Models

Adapters today: `aider`, `amp`, `antigravity`, `auggie`, `claude-code`,
`codex`, `cursor`, `gemini`, `goose`, `mimo`, `opencode`, `openhands`,
`qwen`, plus `mock` for tests.

Event fidelity varies by adapter. SDK-backed adapters (`claude-code`,
`codex`, `opencode`, `mimo`) and `gemini` stream structured tool-call and
tool-result events. Headless CLI adapters (`aider`, `amp`, `antigravity`,
`auggie`, `goose`, `openhands`, `qwen`) stream text output only — tool
activity inside those agents is not visible to cnk. The per-adapter contract
lives in
[`packages/adapters/src/adapters/stream-contracts.ts`](./packages/adapters/src/adapters/stream-contracts.ts).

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

cnk is daemon-first.

- The daemon owns process lifecycle, adapter event streams, CloudEvents
  terminal logs, append-only JSONL control-plane stores, and notification
  delivery.
- The CLI and TUI are thin clients over the same UDS-RPC daemon.
- Adapter auth stays provider-native: `~/.claude/`, `~/.codex/`,
  Antigravity/Gemini homes, and equivalent provider state. cnk does not hold
  API keys.
- Persistent state is JSONL under `~/.cnk/`; no SQLite control plane.

For full daemon, adapter, and storage details, read
[`packages/daemon/README.md`](./packages/daemon/README.md).

## Security And Privacy

cnk persists local run data under `~/.cnk/`, including prompts, working
directories, adapter event streams, transcripts, terminal envelopes, usage
metadata, and notification subscription state. Top-level state files are
created with mode `0o600`; state directories are created with mode `0o700`.

Provider CLIs may keep their own auth, memory, telemetry, and transcripts in
their provider-specific home directories. Review each provider's settings if a
run contains private code or prompts.

Some adapters use unattended tool-approval modes so subagents can complete a
bounded task without interactive prompts. Run cnk from a working directory you
trust, review transcripts before committing changes, and pass stricter
provider options where the underlying adapter supports them.

Delete local cnk state with:

```bash
rm -rf ~/.cnk
```

Security reporting details are in [`SECURITY.md`](./SECURITY.md). Privacy
details are in [`PRIVACY.md`](./PRIVACY.md).

## Demo Plan

Before public launch, record these assets:

- 15-second hero GIF: Codex parent dispatches a Gemini/Codex subagent and gets
  a clean summary.
- 60-75 second terminal video: fan out review/investigation tasks, show TUI
  LiveTail, terminal notification, transcript, and usage.
- 2-5 minute narrated walkthrough: install, first run, and how the
  model catalog chooses routes.

The public launch checklist is in [`docs/launch.md`](./docs/launch.md).

## Repo Layout

```text
packages/
  adapters/        provider adapters and canonical model catalog
  client/          daemon client helpers
  daemon/          cnk daemon, CLI, and OpenTUI TUI
  event/           CloudEvents-shaped event protocol and JSONL stores
  notify/          cnk-notify exec subscriber transport
  runtime/         runtime paths, daemon lifecycle, UDS RPC, singleton lock
docs/
  model-catalog.md generated adapter/model table
  launch.md        public launch checklist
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

cnk is pre-release software. The public launch checklist is tracked in
[`docs/launch.md`](./docs/launch.md): demo assets, GitHub metadata, release
tag, and seeded issues.

ISC License.
