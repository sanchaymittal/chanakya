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

| Slash                         | Action                              |
| ----------------------------- | ----------------------------------- |
| `/codingagent [name]`         | List adapters or set active agent   |
| `/dispatch <agent> <intent>`  | Explicit dispatch                   |
| `/cancel <subagentId>`        | Cancel a subagent                   |
| `/help`                       | Keybind cheatsheet                  |
| `/quit`                       | Quit                                |

## Keybinds

- `Tab` — open AgentPicker modal
- `Esc` — close AgentPicker modal (or `/help` modal)
- `Enter` — submit Composer (dispatch or run slash command)
- `Alt+Enter` — newline in Composer
- `↑` / `↓` — cycle Composer prompt history
- `Ctrl-N` / `Ctrl-P` — next / previous active subagent (sidebar nav)
- `j` / `k` — navigate in AgentPicker
- `q` — close `/help` modal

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
