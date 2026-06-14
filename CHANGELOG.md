# Changelog

All notable changes to this project will be documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Removed
- MCP stdio shim (`cnk serve`) and the `@modelcontextprotocol/sdk` dependency. The product surface is now daemon + CLI + TUI; a parent coding agent embeds cnk by shelling out to the `cnk` CLI. The subscription/signing RPC handlers are unchanged (real daemon RPC, not MCP); the `mcp-tools/` directory is renamed to `rpc-tools/`.

### Added
- Runtime-overridable model catalog: the built-in TypeScript catalog is deep-merged with an optional JSON override at `$CNK_CATALOG` (default `~/.cnk/catalog.json`). Per adapter the override may change `defaultModel` and/or fully replace the `models` list; invalid entries are dropped and a malformed file falls back to the built-in with a warning. JSON only — no code is executed in the daemon.

## [0.1.0] — 2026-06-13

### Added
- Single-package release configuration: Materialize internal workspace dependencies (`cnk-adapters`, `cnk-client`, `cnk-event`, `cnk-runtime`, `cnk-storage`) into `node_modules` during packing using `prepack`/`postpack` scripts (`stage-bundle.mjs`/`clean-bundle.mjs`).
- Retry Policy on Dispatch Pump: Support optional `retryPolicy: { maxRetries: number }` in the dispatch contract, with automatic retry pump and backoff on transient errors.
- Git Worktree Lifecycle: Support optional `worktreeBase: string` in the dispatch contract, automatically spawning and cleaning up ephemeral git worktrees for subagents.
- Worktree CLI: Added new `cnk worktree (create|rm) [args...]` command to manage git worktrees manually.
- Delta Streaming: Compute and stream text and reasoning deltas for `opencode` and `mimo` adapters.

### Fixed
- Qwen adapter startsWith deduplication: Ensure trailing content in the final assistant message is not dropped.
- HeadlessCliAgentAdapter memory leak: Ensure the async event queue is properly closed (`queue.end()`) when terminal events are parsed or the process closes.
- Mimo adapter crash prevention: Switched `@opencode-ai/sdk` import to dynamic import to prevent loading crashes when the SDK is not present.
- Contract validation robustness: Refined `cwd` validation to catch all `..` traversal attempts while supporting trailing/consecutive slashes. Re-exported `validateTarget` from `@sanchaymittal/cnk-event` to eliminate duplicate code.
- Flag injection prevention: Hardened `worktreeBase` and `wtPath` validations against git flag injections.

### Added (cnkcli — Claude Code-style visual clone)
- BannerHeader: top-of-app banner with mascot + name + version + bun + adapters + cwd
- ToolCallGroup: `●` tool_call + indented `└` tool_result rendering, with Skill special-case
- ThinkingTicker: per-subagent thinking indicator with cnkcli-original verb rotation
- TaskList: static 4-phase progress tracker (init / tool / message / done)
- AgentChip: `@agent-name` chip above composer
- Statusline 2-row format matching claude-code footer
- HintLine extended: `x` cancel + `ctrl+x ctrl+k` cancel-all
- ActiveHistoryPanel: `●/○` markers + tokens column
- Markdown: `# header` + `N. numbered` MdNode types

### Changed
- LiveTail: tool_call + tool_result now collated via ToolCallGroup (no longer flat text)
- Token accumulator: full-JSONL read via new `readAllUsageEvents` (avoids 32KB tail-window undercount)

### Spec / Plan
- docs/superpowers/specs/2026-05-14-cnkcli-claude-code-visual-clone-design.md
- docs/superpowers/plans/2026-05-14-cnkcli-claude-code-visual-clone.md

## Unreleased

### Added

- `cnkcli` (new `packages/tui/`) — interactive Ink-based TUI; k9s-for-cnk persistent shell. Sidebar of every active subagent on the machine across all sessions and dispatchers (cross-session aggregator), tail pane for the selected subagent's event stream, 2-row statusline (aggregate + selected detail), and a prompt with slash commands (`/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`) plus free-text routed to a single active agent (router mode — no meta-LLM). Read+write client of the cnk daemon: UDS-RPC (`dispatch`, `cancel`) for mutations and `fs.watch` (kqueue/inotify) on `~/.cnk/subagents/<id>.jsonl` for the live tail. Auto-spawns the daemon on launch via `ensureDaemonRunning`. Tab toggles focus prompt ↔ sidebar so navigation keys (`j`/`k`/`↑`/`↓`/`Ctrl-X`) don't collide with typing. Prompt history persisted at `~/.cnk/cnkcli-history` (500-cap), active agent at `~/.cnk/cnkcli-state.json` (last-writer-wins shared file). Phase 1 hardcodes the adapter enum (`claude-code`, `codex`, `gemini`, `opencode`, `antigravity`); Phase 3 will promote to a `list_adapters` daemon RPC. Zero LLM tokens charged for the TUI itself — every charged token comes from the dispatched subagent. Install via `cd packages/tui && npm link` after `npm run build`.
- `cnk-statusline` (new `packages/daemon-statusline/`) — standalone Node bin that wires into Claude Code's `statusLine.command` setting and renders live cnk subagent activity in a single line at the bottom of the CC interface (e.g. `⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭 · gemini 4s ⏳`). Read-only consumer of `~/.cnk/cnk.db` (table `subagent_pids`) + `~/.cnk/subagents/<id>.jsonl` (first line for cwd, tail for phase). Cwd-scoped filter, ANSI dim, `(silent Ns)` age suffix, width-aware `+N more` truncation. No source coupling to `@sanchaymittal/cnk`. CC-only in v1; Codex / Gemini / OpenCode tracked upstream (no shipped command-backed statusline primitive yet); Antigravity uses VS Code `StatusBarItem` (separate primitive). Install via `npm link` + `~/.claude/settings.json` `refreshInterval: 2`.
- `cnk run` — sync subcommand modeled on `gh pr view`. Blocks until terminal CE envelope via OS-level push (`fs.watch` → kqueue/inotify, no polling, ~zero CPU/tokens during subagent run); prints to stdout; exits with status code derived from `data.terminal` (0 done, 1 error, 124 timeout, 130 cancelled, 2 invalid). Internally manages a `notify-file` in `$TMPDIR` — caller never sees the temp path. `--timeout <ms>` opt-in (no default; cancel via SIGINT or wrap in shell `timeout(1)`). SIGINT and `--timeout` expiry both fire a `cancel` RPC to the daemon before exiting, so the dispatched subagent stops running rather than orphaning. `--format json|summary|text` selects output shape; harness callers should prefer `--format summary` for ~5-50 tok stdout vs ~500-tok JSON envelope. Replaces the previous multi-step `cnk dispatch ... --notify-exec ... && until [ -s $OUT ]; cat $OUT` recipe with one command.
- npm-workspaces layout: `packages/daemon/`, `packages/notify/`, `packages/daemon-statusline/`, `packages/tui/`. All `private: true` with placeholder version `0.0.0` until first publish decision.
- Root `AGENTS.md` rewritten as the single contract for AI coding agents working in this repo.

### Fixed

- Codex adapter: terminal `done` envelope now carries the model's last `agent_message` text as `data.summary` (was always `''`). The codex SDK does not emit a terminal result event with summary like claude/gemini do, so the synthesized done event hardcoded an empty string; orchestrator callers using `cnk run --format summary` got nothing. Adapter now tracks `lastAssistantText` from `item.completed{type:'agent_message'}.text` and uses it as summary on stream-end. Reasoning-only turns (no `agent_message` items) still yield empty summary by design.
- Antigravity adapter: terminal `done` envelope now carries the model's last message text instead of mis-labeling clean answers as `"max turns reached"`. AG's `runAgent` returns `done:false` whenever `task_complete` wasn't called (`agent.js:60-62` break path), not only on real max-turns; adapter previously labeled every `done:false` as `"max turns reached"` even when the model gave a one-line answer in 1 turn. Adapter now tracks `lastMessage` via the `push()` interceptor and reserves `"max turns reached"` for the case where `acc.turns >= 50` (mirror of AG's hardcoded `MAX_TURNS`).
- Codex adapter: session-level `usage.model` is no longer `null` when the caller didn't pass `--model`. The codex SDK does not expose the effective model — Rust `SessionConfiguredEvent` carries `model` + `model_provider_id` + `service_tier` (`codex-rs/protocol/src/protocol.rs`) but the JSONL exec layer strips all but `thread_id` (`event_processor_with_jsonl_output.rs:393-398`), so the JS SDK has nothing to read. Adapter now echoes `args.model` with a fallback to `DEFAULT_MODELS[0]` (`'gpt-5.4'`); when the caller passes `--model gpt-5` the field reflects that. Doesn't reflect codex CLI's `~/.codex/config.toml` override — proper fix is upstream in `openai/codex`.
- `cnkcli` could not dispatch any subagent (PR #411 → PR #413 follow-up). `DaemonClient.dispatch()` omitted `notify[]`; the daemon's trust boundary rejected every call with `notify[] required: orchestrators MUST use push delivery (zero-token-burn architecture)`. Added `notify?: NotifyTarget[]` to cnkcli's `DispatchInput` and a `defaultNotify()` helper supplying `[{kind:'file', path: tmpdir()/cnkcli-notify-${randomUUID()}.json}]` to both dispatch sites in `App.tsx` (the `/dispatch` slash handler and the free-text dispatch path). cnkcli watches JSONL via `fs.watch` directly, so the notify file's contents are unused — the parameter exists purely to satisfy the daemon's RPC contract.
- `cnkcli` Prompt component triggered `Cannot update a component (App) while rendering a different component (Prompt)` warnings and occasionally failed to clear the buffer after submit (PR #411 → PR #413 follow-up). Root cause: the Enter handler called `onSubmit(prev)` and `setHistIdx(null)` INSIDE a `setBuf((prev) => ...)` functional updater, violating React's "no side effects in updater" rule. Replaced with a `useRef` shadow updated in lockstep with `setBuf` via a `writeBuf(next)` helper; the Enter handler reads `bufRef.current` (always fresh — paste-batch microtask safe) and calls `onSubmit` outside any updater. Added `tests/integration/app-dispatch-e2e.test.tsx` driving the full App composition through `ink-testing-library` against a real daemon — would have caught both this bug and the `notify[]` gap pre-merge.

### Changed

- `cnk dispatch` now requires non-empty `notify[]` — zero-token-burn architecturally enforced; dropped dead `fifo`/`http` `NotifyTarget` kinds.
- **cnkcli:** Renderer rewritten on OpenTUI (`@opentui/core` + `@opentui/react`). Persistent sidebar removed; agent selection now lives in a modal picker (Tab to open). Fixes the sparse-bordered-Box ghost-render layout class observed on Ink. **New prerequisite: Bun ≥ 1.3.0** (`curl -fsSL https://bun.sh/install | bash`). cnk daemon, cnk-notify, cnk-statusline remain on Node. Phase 1 of the OpenTUI rewrite — scrollback emission (P2) and streaming controller (P3) tracked separately.

### Removed

- **cnkcli:** `ink`, `ink-testing-library`, `better-sqlite3` dependencies. The persistent Sidebar (`src/ui/Sidebar.tsx`), TailPane, and Prompt components are removed. Statusline/LiveTail/Composer/AgentPicker replace them.

### Removed (legacy)

- Legacy `chanakya run` orchestrator. Was archived to `old/` in commit
  `1257ff4` (2026-05-06); now deleted entirely from `main`. Reachable via
  `git log --all`.
- Harness wiring directories: `.claude-plugin/`, `.codex/`, `.opencode/`,
  `.ag/`. Users wire their host agent against `cnk serve` directly per
  `packages/daemon/README.md`.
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

### Changed

- Internal package scope `@cnk/relay` → `@sanchaymittal/cnk` and
  `@cnk/notify` → `@sanchaymittal/cnk-notify`.

### Migration (for any future legacy consumer)

- Replace `chanakya run "intent"` calls with `cnk dispatch --intent ...`.
- Replace `chanakya serve --stdio` MCP wirings with `cnk serve`.
- Replace `chanakya status` / `usage` / `tokens` with `cnk status` /
  `cnk usage --runId`.

The `Unreleased` heading converts to a versioned heading at first publish.
