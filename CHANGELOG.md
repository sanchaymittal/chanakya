# Changelog

All notable changes to this project will be documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- `cnk-statusline` (new `packages/cnk-statusline/`) — standalone Node bin that wires into Claude Code's `statusLine.command` setting and renders live cnk subagent activity in a single line at the bottom of the CC interface (e.g. `⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭 · gemini 4s ⏳`). Read-only consumer of `~/.cnk/cnk.db` (table `subagent_pids`) + `~/.cnk/subagents/<id>.jsonl` (first line for cwd, tail for phase). Cwd-scoped filter, ANSI dim, `(silent Ns)` age suffix, width-aware `+N more` truncation. No source coupling to `@sanchaymittal/cnk`. CC-only in v1; Codex / Gemini / OpenCode tracked upstream (no shipped command-backed statusline primitive yet); Antigravity uses VS Code `StatusBarItem` (separate primitive). Install via `npm link` + `~/.claude/settings.json` `refreshInterval: 2`.
- `cnk run` — sync subcommand modeled on `gh pr view`. Blocks until terminal CE envelope via OS-level push (`fs.watch` → kqueue/inotify, no polling, ~zero CPU/tokens during subagent run); prints to stdout; exits with status code derived from `data.terminal` (0 done, 1 error, 124 timeout, 130 cancelled, 2 invalid). Internally manages a `notify-file` in `$TMPDIR` — caller never sees the temp path. `--timeout <ms>` opt-in (no default; cancel via SIGINT or wrap in shell `timeout(1)`). SIGINT and `--timeout` expiry both fire a `cancel` RPC to the daemon before exiting, so the dispatched subagent stops running rather than orphaning. `--format json|summary|text` selects output shape; harness callers should prefer `--format summary` for ~5-50 tok stdout vs ~500-tok JSON envelope. Replaces the previous multi-step `cnk dispatch ... --notify-exec ... && until [ -s $OUT ]; cat $OUT` recipe with one command.

### Fixed

- Codex adapter: terminal `done` envelope now carries the model's last `agent_message` text as `data.summary` (was always `''`). The codex SDK does not emit a terminal result event with summary like claude/gemini do, so the synthesized done event hardcoded an empty string; orchestrator callers using `cnk run --format summary` got nothing. Adapter now tracks `lastAssistantText` from `item.completed{type:'agent_message'}.text` and uses it as summary on stream-end. Reasoning-only turns (no `agent_message` items) still yield empty summary by design.
- Antigravity adapter: terminal `done` envelope now carries the model's last message text instead of mis-labeling clean answers as `"max turns reached"`. AG's `runAgent` returns `done:false` whenever `task_complete` wasn't called (`agent.js:60-62` break path), not only on real max-turns; adapter previously labeled every `done:false` as `"max turns reached"` even when the model gave a one-line answer in 1 turn. Adapter now tracks `lastMessage` via the `push()` interceptor and reserves `"max turns reached"` for the case where `acc.turns >= 50` (mirror of AG's hardcoded `MAX_TURNS`).
- Codex adapter: session-level `usage.model` is no longer `null` when the caller didn't pass `--model`. The codex SDK does not expose the effective model — Rust `SessionConfiguredEvent` carries `model` + `model_provider_id` + `service_tier` (`codex-rs/protocol/src/protocol.rs`) but the JSONL exec layer strips all but `thread_id` (`event_processor_with_jsonl_output.rs:393-398`), so the JS SDK has nothing to read. Adapter now echoes `args.model` with a fallback to `DEFAULT_MODELS[0]` (`'gpt-5.4'`); when the caller passes `--model gpt-5` the field reflects that. Doesn't reflect codex CLI's `~/.codex/config.toml` override — proper fix is upstream in `openai/codex`.

### Changed

- `cnk dispatch` now requires non-empty `notify[]` — zero-token-burn architecturally enforced; dropped dead `fifo`/`http` `NotifyTarget` kinds.

### Removed

- Legacy `chanakya run` orchestrator. Was archived to `old/` in commit
  `1257ff4` (2026-05-06); now deleted entirely from `main`. Reachable via
  `git log --all`.
- Harness wiring directories: `.claude-plugin/`, `.codex/`, `.opencode/`,
  `.ag/`. Users wire their host agent against `cnk serve` directly per
  `packages/cnk/README.md`.
- Per-agent contract files `CLAUDE.md` and `GEMINI.md`. Single contract
  source is `AGENTS.md`.
- Legacy supporting files at the repo root: `entities.json`,
  `mempalace.yaml`, `task.md`, `config/`, `hooks/`, `scripts/`, `ops/`,
  `graphify-out/`, `LICENSE-codeburn.md`.
- Legacy `docs/` content (architecture, cli, harness, observability,
  mcp-server, adding-an-agent, tooling, events, deerflow-features, p40,
  p41, p41-arch/, tasks/, audits/, pre-cnk specs).
- Root `tsconfig.json` + `vitest.config.ts` (targeted deleted `src/` +
  `tests/`).
- `packages/chanakya/` umbrella name-pin. Was an empty `module.exports = {}`
  placeholder for the `@sanchaymittal/chanakya` npm name. Nothing imported
  it; the only product surface is `@sanchaymittal/cnk`. If a programmatic
  umbrella is ever needed, recreate from `git log --all`.

### Added

- npm-workspaces layout: `packages/cnk/`, `packages/notify/`. Both
  `private: true` with placeholder version `0.0.0` until first publish
  decision.
- Root `AGENTS.md` rewritten as the single contract for AI coding agents
  working in this repo.

### Changed

- Internal package scope `@cnk/relay` → `@sanchaymittal/cnk` and
  `@cnk/notify` → `@sanchaymittal/cnk-notify`.

### Migration (for any future legacy consumer)

- Replace `chanakya run "intent"` calls with `cnk dispatch --intent ...`.
- Replace `chanakya serve --stdio` MCP wirings with `cnk serve`.
- Replace `chanakya status` / `usage` / `tokens` with `cnk status` /
  `cnk usage --runId`.

The `Unreleased` heading converts to a versioned heading at first publish.
