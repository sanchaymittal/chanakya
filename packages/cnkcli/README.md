# @sanchaymittal/cnkcli

Interactive TUI for cnk — k9s-for-cnk persistent shell.

## Install

```sh
npm install -g @sanchaymittal/cnkcli
# or, in this monorepo:
cd packages/cnkcli && npm link
```

## Run

```sh
cnkcli
```

Opens the TUI. Auto-spawns the cnk daemon if not running.

## Layout

- **Sidebar (left)** — every active cnk subagent on the machine, across all
  sessions and all dispatchers. `j`/`k` or arrows to navigate.
- **Tail pane (right)** — selected subagent's event stream, newest at bottom.
- **Statusline (bottom)** — aggregate counts + selected detail.
- **Prompt** — free text dispatches to the active agent
  (set with `/codingagent <name>`).

## Slash commands

| Slash                            | Action                            |
| -------------------------------- | --------------------------------- |
| `/codingagent [name]`            | List adapters or set active agent |
| `/dispatch <agent> <intent>`     | Explicit dispatch                 |
| `/cancel <subagentId>`           | Cancel a subagent                 |
| `/help`                          | Keybind cheatsheet                |
| `/quit`                          | Quit                              |

## Keybinds

- `j` / `k` or `↑` / `↓` — navigate sidebar
- `Ctrl-X` — cancel selected subagent
- `Enter` — submit prompt (or focus tail pane if sidebar focused)
- `Alt+Enter` or `Ctrl-J` — newline in prompt
- `↑` / `↓` in prompt — cycle history
- `Ctrl-C` — clear prompt; quit if prompt empty
- `q` — quit (when prompt empty)

## Architecture

cnkcli is a read+write client of the cnk daemon. It reads
`<CNK_HOME>/cnk.db` (RO) and `subagents/<id>.jsonl` via `fs.watch` for the
live pane, and dispatches via the daemon's UDS-RPC `dispatch` / `cancel`
handlers. Zero LLM tokens are charged for the TUI itself — every charged
token comes from the dispatched subagent.

See `docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md`.
