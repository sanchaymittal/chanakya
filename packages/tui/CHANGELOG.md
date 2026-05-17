# Changelog

All notable changes to this project will be documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] — 2026-05-13 (Focus + DetailModal + Intent + Theme)

### Added
- **Focus state machine**: Composer ↔ Panel ↔ Modal. Esc cycles. Composer dimmed (no cursor, theme.dim color) when focus shifted.
- **Intent column** in ACTIVE + HISTORY panels. Sourced from cnk daemon's `subagent_started.intent` (added this PR). Width-conditional (drops at <100 cols).
- **DetailModal**: full-screen bordered JSONL drill-down, opens on Enter, scrolls via ↑↓/j/k/g/G, closes with Esc.
- **HintLine**: focus-aware keybind hints above Statusline.
- **Theme**: Tokyo Night color palette + `NO_COLOR` env honored.
- **Phase coloring**: done=green, error=red, cancelled=yellow, running/thinking=cyan throughout.

### Fixed
- **`history.ts` dead `running` skip** — replaced with cross-reference to `listLiveSubagents`. Currently-running subagents no longer leak into HISTORY panel as `unknown`.
- **`wallSec ≈ 0`** — `startedAt` now derived from first JSONL line's `ts` wrapper, not file mtime. History rows show actual run duration.

### Changed
- **cnk daemon (cross-package)**: `subagent_started` event now carries optional `intent` field. Backward-compatible — old JSONLs continue to parse with `intent === undefined`.
- Statusline segments now color-coded.
- ActiveHistoryPanel focused panel header rendered in accent color.

### Notes
- ScrollbackEmitter viewport grows to ~30 rows worst case (HintLine + Composer + Statusline + Panel + LiveTail). On terminals <35 rows, scrollback emission no-ops; everything else renders correctly.
- Cockpit mode untouched (focus state machine for Cockpit deferred to future spec).

## [Unreleased] — 2026-05-13 (Chat panels)

### Added
- **Chat-mode ACTIVE + HISTORY panels** below LiveTail.
  - ACTIVE shows running subagents (same source as Cockpit table, condensed).
  - HISTORY shows last 20 finished JSONL files on disk (done/error/cancelled/unknown).
  - Ctrl-N / Ctrl-P navigates across both panels; selected row drives LiveTail drill-down.
  - Selection tracked by subagentId (stable across row churn — if a row transitions active→history, selection follows).
- **`listHistorySubagents()`** pure module (read disk, sort by mtime, derive phase from events).
- **`useHistory()`** hook (mirrors useSubagents pattern at 5s tick).
- **Statusline `· N history` segment** when history is non-empty and terminal width ≥ 80 cols.

### Notes
- ScrollbackEmitter viewport bumped to 26 rows (was 12). On terminals < 30 rows, scrollback region shrinks; cnkcli still works fully.
- Cockpit mode unchanged — ACTIVE+HISTORY is Chat-mode only.
- Out of scope (separate spec): color/theming, banner, message identification, slash autocomplete, markdown rendering, streaming agent reply.

## Unreleased

### Added

- **Chat and Cockpit modes** — Alt-1 / Alt-2 switches between them. Chat mode displays LiveTail with native scrollback emission. Cockpit mode shows a k9s-style table of active subagents. Mode persists in `~/.cnk/cnkcli-state.json`.
- **Native scrollback emission** (Chat mode) — finalized events (`tool_call`, `tool_result`, `message`, `done`, `error`, `subagent_started`, `agent_init_ok`, `agent_init_failed`) push above the inline viewport into the terminal's native scrollback via DECSTBM (`\x1b[t;br`) + Reverse-Index (`\x1bM`) escape sequences. Port of codex-rs/tui `insert_history.rs` algorithm. Zellij and tmux detection: falls back to Chat-only LiveTail mode (no native scrollback emission).
- **CockpitTable** — k9s-style table showing active subagents with columns for adapter, wall clock time, agent age, and status. Ctrl-N / Ctrl-P selection; Enter drills down into LiveTail for the selected subagent.
- **`/cancel.` slash sugar** — cancels the subagent at the current Cockpit selection without typing the UUID.
- **Block cursor `█`** in Composer for clearer cursor visibility.

### Fixed

- **Layout top-anchored** (was: visible empty rows below Composer when LiveTail grew). Root container now uses `justifyContent="flex-end"` + `useTerminalDimensions()` so Composer is structurally pinned to the bottom row.
- **Perceived input freeze post-dispatch** (was: typing seemed to do nothing after Enter on first message). Same root cause as the layout bug — Composer drifted down as LiveTail grew. Bottom-anchor fixes both.

### Changed

- **Renderer rewritten on OpenTUI** (`@opentui/core` + `@opentui/react`). Replaces Ink. Persistent Sidebar removed; agent selection now lives in AgentPicker modal (Tab to open). Fixes the sparse-bordered-Box ghost-render layout bug observed in Ink. **New prerequisite: Bun ≥ 1.3.0** (daemon and other packages remain on Node).

### Removed

- Ink-based components: Sidebar, TailPane (replaced by ChatView/CockpitView wrapper). Dependencies: `ink`, `ink-testing-library`, `better-sqlite3`.

### Notes

- **macOS**: Alt-1 / Alt-2 require Option key set as "Esc+" or "Meta" in terminal preferences (default in Terminal.app and iTerm2).
- **Mode 3 (Fleet — read-only observability dashboard)** deferred to separate spec.
