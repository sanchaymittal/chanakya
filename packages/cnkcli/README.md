# @sanchaymittal/cnkcli

Interactive TUI for cnk — k9s-for-cnk persistent shell, built on
[OpenTUI](https://github.com/nicholasgasior/opentui) (`@opentui/core` +
`@opentui/react`).

## Prerequisites

- **Bun ≥ 1.3.0** (renderer + bin runtime)

  ```bash
  curl -fsSL https://bun.sh/install | bash
  ```

- Node ≥ 20 (for the rest of the cnk workspace — cnk daemon, cnk-notify,
  cnk-statusline all remain on Node/npm)
- cnk daemon available (`cnk serve` or auto-spawned on launch)

## Install

```bash
# From the monorepo root:
npm install
npm run -ws build
cd packages/cnkcli && npm link
```

The resulting `cnkcli` bin has a `#!/usr/bin/env bun` shebang. `npm link`
places it alongside other npm-linked bins (typically
`~/.nvm/.../bin/cnkcli`). Bun must be on `$PATH` for the symlink to resolve
at runtime.

## Run

```bash
cnkcli
```

Opens the TUI. Auto-spawns the cnk daemon if not already running.

## Modes

cnkcli has two viewport layouts over the same daemon state:

| Mode | Hotkey | Purpose |
|---|---|---|
| Chat (default) | Alt-1 | Single-thread conversation. Finalized events emit to native terminal scrollback. Closest to codex / claude-code. |
| Cockpit | Alt-2 | k9s-style fan-out table with drill-down LiveTail. Best when running multiple subagents in parallel. |

Mode persists across launches via `~/.cnk/cnkcli-state.json`.

**State preserved across mode switch:** active agent, composer buffer, history.

**State reset on mode switch:** drill-down selection (re-derived from rows[0]).

> **Note (macOS):** Alt-1 / Alt-2 require the Option key to be set as "Esc+" or "Meta" in your terminal preferences (default in Terminal.app and most iTerm2 profiles).

### Chat-mode panels

Chat mode shows two small panels below the live tail:

- **ACTIVE** — running subagents (mirrored from `~/.cnk/cnk.db`, filtered by PID alive)
- **HISTORY** — last 20 finished subagents from `~/.cnk/subagents/*.jsonl` sorted by recency

Ctrl-N / Ctrl-P navigates across both panels (active first, history below). The selected row drives the LiveTail above — for active subagents that's real-time events; for history that's the static tail of the JSONL.

If a running subagent finishes while selected, the selection follows it into the HISTORY panel — no drill-down target loss.

## Layout

Bottom-anchored three-zone layout (no persistent sidebar):

```
┌────────────────────────────────────────┐
│ LiveTail (last 10 events, no border)   │
├────────────────────────────────────────┤
│ cnk · N active · Σ Ns wall · daemon✓   │
│ <selected-id> · <adapter> · <phase> ·  │
├────────────────────────────────────────┤
│ [agent] > <buffer>_                    │
└────────────────────────────────────────┘
```

- **LiveTail** — last 10 event lines from the selected subagent's JSONL stream
  (`~/.cnk/subagents/<id>.jsonl`), read via `fs.watch`. No border, no
  padding. Shows "no subagents active — dispatch one to view its tail"
  when none is selected.
- **Statusline** — 2 rows: aggregate counts + selected subagent detail.
- **Composer** — free-text input line. Prefixed by the active agent name.
  Slash commands and plain text both land here. History persisted at
  `~/.cnk/cnkcli-history` (500-cap).
- **AgentPicker modal** — Tab opens a picker listing available adapters; Enter
  selects and closes. Replaces the persistent Sidebar from Phase 1 (Ink).

## Slash commands

| Command | Action |
|---|---|
| `/codingagent <name>` | Set active agent (claude-code / codex / gemini / opencode / antigravity) |
| `/dispatch <intent>` | Dispatch new subagent with active agent |
| `/cancel <subagentId>` | Cancel a subagent by uuid |
| `/cancel.` | Cancel currently selected (Cockpit mode — uses Ctrl-N/Ctrl-P selection) |
| `/help` | Show keybinds modal |
| `/quit` | Close daemon connection + exit |

## Keybinds

cnkcli has three focus states: **Composer** (default), **Panel**, **Modal**. Esc cycles between them.

### Composer focused (default)

| Key | Action |
|---|---|
| (typing) | Append to prompt |
| Enter | Submit |
| Alt+Enter | Newline in prompt |
| ↑ / ↓ | Cycle prompt history |
| Esc | Shift focus to ACTIVE/HISTORY panel (if rows exist) |
| Alt-1 / Alt-2 | Switch mode (Chat / Cockpit) |
| Tab | Open AgentPicker |
| Ctrl-C | Quit |

### Panel focused (Esc from Composer)

| Key | Action |
|---|---|
| ← / → | Toggle ACTIVE ↔ HISTORY |
| ↑ / ↓ | Navigate row in focused panel |
| Enter | Open DetailModal for selected row |
| Esc | Return focus to Composer |

### Modal focused (Enter on row)

| Key | Action |
|---|---|
| ↑ / ↓ or j / k | Scroll JSONL events |
| g | Jump to top |
| G | Jump to bottom |
| Esc | Close modal, return to Panel |

## UX — Claude Code-style visual

The TUI renders banner, agent chip, thinking ticker, and tool-call
bullets matching the Claude Code aesthetic while keeping cnkcli's
own multi-agent dispatch model.

- **Banner**: name + version + bun + adapters + cwd
- **Subagent panel**: `● selected / ○ others` with token counts
- **Tool calls**: `● tool_name` + indented `└ result`
- **Thinking ticker**: `Pondering… (5s · ↓2.1k tokens · thinking)` per active subagent
- **Task list**: 4-phase tracker (init / tool / message / done)
- **Status line**: cwd, git branch, bun version, active agent, daemon health, uptime
- **Theme**: Tokyo Night (NO_COLOR-aware)

Keybinds (panel focus): ↑↓ nav · ←→ panel · Enter detail · `x` cancel · `ctrl+x ctrl+k` cancel-all · Esc back to composer.

## Color

Theme follows Tokyo Night palette. Set `NO_COLOR=1` env var to disable.

## Architecture

cnkcli is a read+write client of the cnk daemon:

- **Read** — `~/.cnk/cnk.db` (SQLite, RO) for the subagent list; per-run
  JSONL (`~/.cnk/subagents/<id>.jsonl`) watched via `fs.watch` for the live
  tail. Zero polling.
- **Write** — daemon UDS-RPC `dispatch` / `cancel` handlers.
- **Runtime** — Bun 1.3+. The OpenTUI renderer (`@opentui/core` +
  `@opentui/react`) replaces Ink and uses a different reconciler; ghost-border
  artifacts from Ink's cursor-up-and-clear strategy are eliminated.
- **Alt-screen** — TUI enters the alternate screen buffer on start
  (`\x1b[?1049h`) and leaves on exit (`\x1b[?1049l`), matching vim/htop.
  Scrollback is never dirtied.

Zero LLM tokens are charged for the TUI itself — every charged token comes
from the dispatched subagent.

## Test

```bash
bun --bun run vitest
```

## Related

- [cnk daemon](../cnk/README.md) — core daemon this TUI connects to
- [cnk-statusline](../cnk-statusline/README.md) — single-line statusline for
  Claude Code's `statusLine.command`
- [Design spec](../../docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md)
