# cnkcli — agnostic interactive TUI for cnk

**Date:** 2026-05-10
**Status:** Draft (awaiting review)
**Placeholder name:** `cnkcli` (final name TBD — leave the bin entry stable
once chosen; consumers will hard-link).
**Scope:** Cross-harness terminal UI. Provider-agnostic. Read+write client of
the cnk daemon. Companion to `packages/daemon-statusline/` (single-line CC
plugin) — covers the same gap on harnesses that have no statusline primitive
(codex, gemini, opencode, AG) by owning its own surface.

## Problem

`cnk-statusline` (PR #408, merged) gives Claude Code orchestrators a live one-line view
of cnk subagents inside the CC TUI. Codex, Gemini, OpenCode, Antigravity have
no equivalent shell-cmd statusline primitive shipped — see issues
[openai/codex#20043](https://github.com/openai/codex/issues/20043),
[google-gemini/gemini-cli#8191](https://github.com/google-gemini/gemini-cli/issues/8191),
[anomalyco/opencode#8619](https://github.com/anomalyco/opencode/issues/8619).
Building a per-harness shim for each is fragile and high-maintenance.

A standalone TUI owned by cnk dodges the per-harness fragmentation entirely:
the operator opens `cnkcli` in any pane, sees every active subagent system-wide
regardless of who dispatched it, and can dispatch / cancel / inspect from
the same window.

## Goal

Single binary `cnkcli` that:

1. Renders a live aggregator of all active cnk subagents across every dispatcher
   on the machine (cross-session, cross-harness).
2. Lets the operator dispatch new subagents interactively via a persistent
   prompt + slash commands.
3. Replaces the bash chains
   (`cnk dispatch ... && cnk tail ... && cnk usage ...`) with a single front
   door for interactive use, while leaving the existing `cnk *` CLI untouched
   for scripts / CI / MCP.

**Zero token burn for the TUI itself.** cnkcli runs no LLM. It is a local
viewer and an RPC-driver for the cnk daemon — every token charged is a token
the dispatched subagent would have charged anyway. This matches the
north-star in `feedback_inline_mode_dropped_cost_not_wall_2026_05_10`:
optimise harness tokens-per-invocation, not subagent wall. cnkcli adds zero
new orchestrator-side burn.

**Mental model:** k9s for cnk. `lazygit` for subagent fan-out.

## Non-goals

- **cnk does not gain its own LLM loop.** No meta-orchestrator. Free-text typed
  into the prompt routes via daemon dispatch to one selected adapter (router
  mode). Writing a `claude-of-claude` is out of scope; cnk stays a broker.
- **Replacing the existing `cnk` CLI.** `cnk dispatch / tail / usage / sub /
  status / cancel / rotate / run / serve` keep working unchanged. cnkcli is
  an additional interactive surface, not a migration. Scripts and the MCP
  shim continue to call the CLI.
- **Multi-machine view.** Local-only. No remote daemons, no SSH transport.
  cnk daemon lives at `<CNK_HOME>/sock`; cnkcli connects to that one socket.
- **Persistent log archive.** TUI keeps an in-memory scrollback per subagent
  (last N events). Long-term history stays in
  `<CNK_HOME>/subagents/<id>.jsonl` — operator can `tail -f` or use
  `cnk usage --runId` for archaeology.
- **Replacing `cnk-statusline`.** The CC plugin is a different product
  (single-line, embedded in CC's chrome). Both ship; users pick.
- **MCP twin.** TUI is an interactive surface. The AGENTS.md L31-33 parity
  rule (`cnk is daemon-first. The CLI and MCP shim are thin proxies over the
  same UDS-RPC daemon. Don't add features to one surface without the other`)
  applies to **daemon capabilities**, not to interactive front-ends. cnkcli
  exposes nothing the daemon doesn't already expose; it composes existing
  RPCs (`dispatch`, `cancel`, `tail`, `subscribe`) into a TUI. No new MCP tool
  is needed; an MCP "open TUI" tool is nonsensical.

## Package boundary

New workspace package: `packages/tui/`.

- Standalone npm bin: `cnkcli` (script entrypoint at
  `packages/tui/dist/main.js`). Mirrors `packages/daemon-statusline` split:
  `src/main.ts` (bin, unconditional `main()`) + `src/cli.ts` (exports).
  See feedback memory `feedback_esm_bin_split_files_not_argv_gate_2026_05_10`
  — never use `import.meta.url == argv[1]` gate; broken under `npm link`.
- Imports from `@sanchaymittal/cnk` only the **stable client surface**:
  - `client/uds-client.js` — `UdsClient` for daemon RPC.
  - `client/paths.js` — `sockPath()`, `<CNK_HOME>` resolution.
  - `client/spawn.js` — `ensureDaemonRunning()` (so opening cnkcli boots
    the daemon if missing).
- Read-side data sources, same contract as `cnk-statusline` (see
  `reference_cnk_filesystem_consumer_contract_2026_05_10` memory):
  - `<CNK_HOME>/cnk.db` (SQLite, RO) — table `subagent_pids`.
  - `<CNK_HOME>/subagents/<subagent_id>.jsonl` — append-only event JSONL.
  - `<CNK_HOME>/events/<subagent_id>.jsonl` — terminal CE only.
- Write-side: only via daemon RPC. cnkcli never writes to `cnk.db` or JSONL
  directly. RPC verbs used: `dispatch`, `cancel`, `tail`, `subscribe`,
  `unsubscribe`, `list_subscriptions`, `sub_ping`, `rotate_signing_key`.
- Renderer: [Ink](https://github.com/vadimdemedes/ink) — React-for-terminal,
  TS-native, used internally by Claude Code itself, well-known stack for
  team. Layout primitives: `<Box flexDirection>`, `<Text>`, `useInput()`.
- Runtime deps: `ink`, `react`, `better-sqlite3` (RO db reads), and the
  existing cnk client surface. **Acknowledged trade-off:** cnk-statusline
  ships with one runtime dep (`better-sqlite3`); cnkcli adds Ink + React +
  reconciler. Larger install footprint than the rest of cnk's "thin"
  posture. Justified by the interactive-UI scope; raw ANSI would be the
  alternative and carries 5–10× more boilerplate for sidebar/scroll/input.
- Render helpers (`phase.ts`, `time.ts`, `render.ts`) are **vendor-copied**
  from `packages/daemon-statusline/src/` into `packages/tui/src/render/`.
  Avoids cross-package coupling; the helpers are ~50 LOC each and stable.
  If a third helper grows, promote to a shared package then.

## High-level architecture

```
operator's terminal pane               packages/tui                 cnk daemon
         │                                    │                            │
         │  $ cnkcli                          │                            │
         ├──────────────────────────────────► │                            │
         │                                    │ ensureDaemonRunning()      │
         │                                    ├──────────────────────────► │
         │                                    │                            │
         │                                    │ open cnk.db RO             │
         │                                    │ fs.watch(subagents/)       │
         │                                    │ fs.watch(cnk.db-wal)       │ ← writes
         │                                    │ poll subagent_pids 1Hz     │   db + jsonl
         │                                    │                            │
         │  Ink render loop (React)           │                            │
         │  ┌───────────────────────────┐     │                            │
         │  │ ◀ sidebar │  tail pane  ▶ │     │                            │
         │  │  list of  │   selected   │     │                            │
         │  │  active   │   subagent   │     │                            │
         │  │  subagts  │   events     │     │                            │
         │  ├──────────────────────────┤     │                            │
         │  │ statusline (1–2 rows)    │     │                            │
         │  ├──────────────────────────┤     │                            │
         │  │ > prompt  active=cc-code │     │                            │
         │  └──────────────────────────┘     │                            │
         │                                    │                            │
         │  user types intent + Enter         │                            │
         │  ────────────────────────────────► │ dispatch RPC               │
         │                                    ├──────────────────────────► │
         │                                    │ ◄────── subagentId         │
         │                                    │                            │
         │                                    │ subscribe(id) (event push) │
         │                                    ├──────────────────────────► │
         │                                    │ ◄── push notifications     │
         │                                    │     into tail pane         │
         │                                    │                            │
         │  user presses Ctrl-X on selected   │                            │
         │  ────────────────────────────────► │ cancel RPC                 │
         │                                    ├──────────────────────────► │
```

## TUI layout

```
┌─ cnkcli  ~/github/chanakya  daemon✓ v0.7.3 ──────────────────────────────┐
│                                                                          │
│ ▍ active (3)                  │ ◯ 6abc claude-code  feat/cnk-tui         │
│ │ ► 6abc cc-code  ⚙  12s 4.2k │   ─────────────────────────────────────  │
│ │   8def codex   💭   8s 1.1k │   16:24:08  user: implement TUI sidebar  │
│ │   1f2a gemini  ⏳   4s 2.3k │   16:24:11  tool_use: Read packages/...  │
│ │                              │   16:24:13  tool_result: ok             │
│ │ recent (terminated, last 5)  │   16:24:14  msg: Looking at the cur...  │
│ │   d5c1 codex   ✓ done  18s   │   16:24:18  💭 (silent 4s)              │
│ │   3aa9 cc-code ✗ error  9s   │   ────────────────────── live ──────── │
│ │                              │                                          │
├──────────────────────────────────────────────────────────────────────────┤
│ cnk · 3 active · Σ 24s wall · Σ 7.6k tok · daemon✓ · active=claude-code  │
│ 6abc · cc-code · phase=tool · 12s · 4.2k tok · cwd=~/github/chanakya     │
├──────────────────────────────────────────────────────────────────────────┤
│ ▎ /codingagent claude-code                                          ⏎   │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Sidebar** (left, ~30 cols): two sections — `active` (live subagents,
  scrollable) and `recent` (last 5 terminated, dimmed). Each row:
  `<short-id> <agent> <phase-glyph> <wall> <tokens>`. Selected row has cursor `►`.
- **Tail pane** (right, fills remaining): selected subagent's recent events,
  newest at bottom, auto-follow on if cursor at bottom; pinning to scrollback
  pauses follow until user presses `End`. Reads from
  `subagents/<id>.jsonl` via `fs.watch` (kqueue/inotify) — this is the
  same OS-push primitive `cnk run` (PR #405) uses; no polling. The daemon's
  `subscribe` RPC is **not** an alternative here: it registers an outbound
  HTTP webhook for terminal events and is the wrong shape for in-process
  consumers. fs.watch is both the floor and the ceiling for cnkcli's tail
  stream. (See Open Q on a future `tail_stream` push RPC.)
- **Statusline** (bottom strip, 1–2 rows): row 1 = global aggregate, row 2 =
  selected subagent detail. Row 2 collapses if nothing selected. Reuses the
  `phase.ts` + `time.ts` + `render.ts` rendering helpers from
  `packages/daemon-statusline/src/` — extract these into a tiny shared module
  (`packages/daemon-statusline/src/render.ts` already does the per-subagent
  one-line render; export it).
- **Prompt** (bottom): single-line input. Free-text dispatches to active
  agent. Slash commands route to handler table. Tab completes slash names.

## Slash command surface

cnkcli composes the existing daemon RPCs. Slash names mirror existing CLI
subcommand names where they exist; new picker-style commands are added.

| Slash                              | Daemon RPC / action                  | Notes                                                                      |
| ---------------------------------- | ------------------------------------ | -------------------------------------------------------------------------- |
| `/codingagent [name]`              | none (TUI-local state)               | List adapters; arg sets active agent. Free-text dispatches go here.        |
| `/dispatch <agent> <intent>`       | `dispatch`                           | Explicit dispatch; bypasses active-agent selection.                        |
| `/cancel <id>`                     | `cancel`                             | Cancel a subagent. `Ctrl-X` on selected row is the keybind shortcut.       |
| `/tail <id>`                       | `tail` + focus pane                  | Equivalent to clicking sidebar row.                                        |
| `/usage [--runId|--since|--agent]` | `usage` (read cnk.db)                | Modal overlay with totals. `q` closes.                                     |
| `/sub list`                        | `list_subscriptions`                 | Modal.                                                                     |
| `/sub create <url> [opts]`         | `subscribe`                          | Modal form.                                                                |
| `/sub delete <id>`                 | `unsubscribe`                        |                                                                            |
| `/sub ping <id>`                   | `sub_ping`                           |                                                                            |
| `/status`                          | daemon health probe                  | Modal: pid, sock path, uptime, queue depth, signing-key fingerprint.       |
| `/rotate`                          | `rotate_signing_key` (with confirm)  | Two-step modal — destructive, must type `rotate` to confirm.               |
| `/help`                            | TUI-local                            | Cheatsheet overlay.                                                        |
| `/quit` (or `q` on empty prompt)   | TUI-local                            | Detaches subscriptions, closes db handle, exits 0. Subagents keep running. |

**Free text** (no leading `/`): treated as `dispatch <active-agent> <text>`.
If no active agent set (`/codingagent` never called), shows error and
prompts the user to pick one — **does not** auto-pick a default. Avoids
"surprise dispatch to gemini because gemini sorts first alphabetically."

**Tab completion:** completes slash names against the handler table; for
`/codingagent`, completes against the adapter registry returned by the
daemon (so new adapters show up without TUI rebuild).

## Keybinds (modal-free)

| Key               | Action                                              |
| ----------------- | --------------------------------------------------- |
| `↑ / ↓` or `j/k`  | Move sidebar selection.                             |
| `Enter`           | If in sidebar: focus tail pane. If in prompt: send. |
| `Tab`             | Toggle focus prompt ↔ sidebar. Or complete slash.   |
| `PgUp / PgDn`     | Scroll tail pane.                                   |
| `End`             | Jump tail to live tail (auto-follow on).            |
| `Ctrl-X`          | Cancel selected subagent (with confirm modal).      |
| `Ctrl-L`          | Redraw / clear scroll buffer.                       |
| `Ctrl-C`          | If prompt has text: clear prompt. If empty: quit.   |
| `q`               | Quit (only when prompt empty and not in modal).     |

`Ctrl-C` semantics deliberately mirror shells (clear-then-exit) rather than
"cancel selected subagent" — operators muscle-memory `Ctrl-C` to abort a
typed command, and accidentally killing a subagent that way would be a
sharp edge. Cancellation is `Ctrl-X` (and `/cancel`).

## Data flow

### Read path (live pane + statusline)

1. On launch: open `<CNK_HOME>/cnk.db` read-only via `better-sqlite3`.
2. Initial query: `SELECT * FROM subagent_pids ORDER BY started_at DESC`.
3. For each row: `process.kill(pid, 0)` for liveness — dead pids drop to
   `recent` section if recent, else dropped from view.
4. For each live row: read first line of
   `<CNK_HOME>/subagents/<id>.jsonl` to extract `cwd` and start metadata.
5. `fs.watch('<CNK_HOME>/subagents/', { recursive: false })` for new files
   (new dispatch from anywhere on the machine appears in sidebar).
6. For the **selected** subagent: `fs.watch` its JSONL for tail pane updates.
   Tail-window read of last 32 KB on each event (covers big tool_results —
   see `reference_cnk_filesystem_consumer_contract`).
7. 1 Hz timer for wall-clock + token-rate refresh of statusline only (event
   stream is push; clock display is pull).

### Write path (dispatch + cancel)

- All mutations go through `UdsClient` (`packages/daemon/src/client/uds-client.js`).
- Same envelope shape as `cnk dispatch` CLI — cnkcli is a peer client of the
  same RPC surface, not a parallel implementation.
- On dispatch: optimistically insert pending row in sidebar with placeholder
  id; replace with real id on RPC reply. If dispatch RPC errors, show
  inline toast and remove the placeholder.
- On cancel: optimistic phase-glyph swap to `✗ cancelling`; daemon emits
  terminal CE with `summary='cancelled'` shortly after.

## Active-agent state

- Held in TUI memory. Default = none on first launch. User must
  `/codingagent <name>` before free-text dispatches work.
- Persisted across cnkcli restarts in `<CNK_HOME>/cnkcli-state.json`
  (single field: `{ activeAgent: string | null }`) — **shared across all
  cnkcli instances on the machine**. Last writer wins; pane B inherits
  pane A's most recent `/codingagent`. This is intentional: keeps the
  state model trivially simple (one file, one field) and matches operator
  expectation that "the agent I picked stays picked." If two operators
  want independent active agents, they use `/codingagent` per pane —
  it's one keystroke, not a problem worth a per-pid state file.
- Removing `cnkcli-state.json` resets to default. cnkcli writes the file
  on every successful `/codingagent <name>` call (one-line JSON; no fsync
  required — race with concurrent writers is acceptable since last-wins
  is the contract).
- **Adapter list is hardcoded in cnkcli for Phase 1:**
  `['claude-code', 'codex', 'gemini', 'opencode', 'antigravity']`. Confirmed
  via grep — the daemon does not currently expose a `list_adapters` RPC
  (registered handlers: `dispatch, tail, cancel, subscribe, unsubscribe,
  list_subscriptions, sub_ping, rotate_signing_key`). Phase 3 promotes
  this to a daemon RPC so new adapters surface without a TUI rebuild.

## Cross-session story

Multiple cnkcli instances may run concurrently (e.g., one per tmux pane).
- Each instance opens its own RO db handle and its own `fs.watch` set —
  no contention on writes.
- Each instance dispatches independently; new subagents from any cnkcli
  appear in every cnkcli instance's sidebar (because they all read the same
  `subagent_pids` table).
- Cancel is idempotent at the daemon: cancel-after-cancel is a no-op.
- Active-agent state is **per-instance**, not shared. State file is an
  intent declaration of the most recent cnkcli's setting; subsequent
  launches re-read it. Cross-pane consistency is not a goal.

## Daemon lifecycle

- **cnkcli auto-spawns the daemon on launch.** Calls
  `ensureDaemonRunning()` (existing `client/spawn.js`) before opening the
  TUI surface. Matches `cnk dispatch` and `cnk run` posture — interactive
  surfaces own daemon liveness, never refuse-to-launch with a
  `cnk daemon start` instruction. cnk-statusline (read-only) does not
  spawn; cnkcli (read+write) does. Trade-off acknowledged: opening cnkcli
  to look around will start a background daemon if none exists. Acceptable;
  the daemon is cheap and the operator typically wants to dispatch anyway.
- **cnkcli does not stop the daemon on quit.** Subagents stay alive,
  daemon keeps running, scrollback is gone — reattach is just `cnkcli`
  again.

## Error handling

- **Daemon spawn failure on launch:** if `ensureDaemonRunning()` fails,
  exit 1 with the daemon error printed — do not enter the TUI in a
  half-functional state.
- **Daemon dies during session:** UDS client emits `disconnect`; render a
  red bar across statusline `daemon ✗ — reconnecting…` and back-off retry
  every 1s. FS-watch and read-side keep working (db is RO; jsonl is
  append-only). Dispatches and cancels are queued and retried once
  reconnected, with a 30s ceiling before giving up and showing toast.
- **JSONL malformed line:** skip with stderr log, do not crash render loop.
  (Same posture as cnk-statusline.)
- **db.sqlite locked:** read-only handle should not contend, but if it does,
  exponential backoff up to 1s; surface as transient warning.
- **Adapter not in registry on `/codingagent foo`:** error toast with
  suggestion (Levenshtein top-3 from registry).

## Distribution

- New workspace member added to root `package.json` workspaces array.
- TS build via `tsc` (mirrors cnk-statusline; no bundler).
- Bin entry: `bin/cnkcli`.
- Smoke recipe: `npm install && npm run build && cd packages/tui &&
  npm link && which cnkcli && cnkcli` (must open TUI; q to quit; exit 0).
- Tests: `vitest` w/ `ink-testing-library` for component snapshots, plus
  integration tests that spawn a fake daemon (reuse cnk's test fixtures
  if any) and assert dispatch/cancel/tail render flows.

## Interaction details

- **Prompt history.** Up / Down arrows in the empty-or-leading-position
  prompt cycle through the last 50 submitted entries. History persisted
  to `<CNK_HOME>/cnkcli-history` (one entry per line, last 500 capped).
  Standard shell expectation; not specifying it would generate the
  bug-report on day one.
- **Multiline input.** `Shift+Enter` inserts a newline in the prompt;
  `Enter` submits. Matches Claude Code convention. For very long intents,
  `Ctrl-E` opens `$EDITOR` with the current prompt buffer; on save+exit
  the buffer is reloaded into the prompt for review before submit.
- **Concurrent dispatches from one cnkcli.** Fire-and-forget. User
  dispatches A, before A finishes types B + Enter — both run in parallel,
  both appear in the sidebar. The prompt does not block on in-flight
  dispatches. Sidebar selection follows the most recently dispatched
  subagent unless the user has manually selected another row (in which
  case selection sticks).
- **Selection follows new dispatches by default**, but is sticky once
  the user has navigated with `j/k` or arrows — until they press `g`
  (go-to-newest).

## Performance budget

- Render-on-event with sub-100 ms latency from JSONL append (or RPC
  reply) to visible update. Ink reconciler does the diffing; cnkcli's
  job is to not over-render.
- FS-watch limit on macOS is generous (kqueue is per-process); on Linux
  inotify watches default to 8192. Watch only the selected subagent's
  jsonl plus the parent dir — not every jsonl.
- Live-pane refresh on event push, not polling. 1 Hz fallback timer only
  drives wall-clock display.
- Statusline render lifted from `cnk-statusline` (already <300 ms target);
  TUI invokes the same renderer in-process — should be sub-ms.

## Testing strategy

- **Component tests** (Ink + `ink-testing-library`): sidebar render, tail
  scroll, prompt input, slash parsing, keybind dispatch.
- **Integration tests:** spawn a real cnk daemon (existing test harness in
  `packages/daemon/test/`), dispatch a no-op subagent, assert sidebar row
  appears within 200 ms, terminal envelope flips row to `recent` within
  500 ms of completion.
- **Visual regression:** capture render output as plain-text snapshots
  (Ink supports this) — committed alongside tests, regen on change.
- **Daemon-down test:** kill daemon mid-session, assert reconnection bar
  appears and dispatches queue.

## Open questions

1. **`tail_stream` push RPC.** fs.watch covers Phase 1 (works on macOS +
   Linux, no daemon code change). Phase 3 candidate: a daemon RPC that
   streams JSONL lines for a given subagent over the existing UDS socket.
   Cuts dependency on the OS file-watch budget (Linux inotify default
   = 8192) and removes one read path (TUI no longer needs RO db / fs
   access — just the socket). Defer until a real ceiling is hit.
2. **Active-agent default.** Spec says no default on first launch —
   user must explicitly `/codingagent <name>`. Alternative: pick the
   most recently dispatched agent across all sessions (`ORDER BY
   started_at DESC LIMIT 1` from `subagent_pids`). Lower friction, more
   magic. Current spec choice = explicit; revisit if friction surfaces.
3. **Multi-agent fan-out from TUI.** Out of scope for v1 (matches
   "single active agent" decision). v2 candidate: `/fanout
   claude-code,codex,gemini <intent>` shorthand + tabbed tail pane.
4. **Mouse support.** Ink supports mouse events; would enable
   click-on-row selection. Cost: a few dozen lines + reflow on resize.
   Not v1.
5. **Color scheme + theme.** v1 = single dark theme matching CC's
   palette. Theme config is a v2 nice-to-have.
6. **Process resilience.** If cnkcli is the foreground process and the
   terminal is closed, in-flight dispatches keep running (they're on the
   daemon, not in cnkcli). Reattach is just `cnkcli` again — sidebar
   re-populates from `subagent_pids`. Correct-by-construction; spec
   calls it out so reviewers don't ask.

## Phasing

- **Phase 1 (this spec):** scaffold package, daemon RPC client wiring,
  sidebar + tail pane + statusline + prompt, `/codingagent`, `/dispatch`,
  `/cancel`, `/help`, `/quit`, prompt history, `Shift+Enter` newline,
  hardcoded adapter enum. ≈800–1200 LOC + tests.
- **Phase 2:** `/usage`, `/sub *`, `/status`, `/rotate` modals.
  ≈400 LOC.
- **Phase 3:** `list_adapters` daemon RPC promotion (~20 LOC daemon-side
  + ~10 LOC cnkcli swap from hardcoded enum), `tail_stream` daemon RPC
  if fs.watch ceiling is hit, multi-agent fan-out (`/fanout`), mouse
  support, theme config.

Phases ship in separate PRs to keep review surface small.

## Security

- cnkcli is a local-only client of a local UDS — no remote attack surface.
- HMAC signing of cnk events stays handled by daemon; TUI does not hold
  the signing key.
- `/rotate` requires explicit text confirmation, mirroring CLI behaviour
  for destructive commands (codify per `careful` skill spirit).
- File reads are RO. SQLite handle opened with `readonly: true` flag.

## What this spec is **not** answering

- Final binary name (`cnkcli` is placeholder).
- Bundling / installer story for non-monorepo users (npm install only;
  Homebrew tap deferred).
- Telemetry (none in v1).
