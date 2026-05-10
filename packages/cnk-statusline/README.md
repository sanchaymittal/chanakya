# @sanchaymittal/cnk-statusline

Claude Code statusline integration for cnk live subagent activity.

## What it shows

A single line at the bottom of Claude Code, refreshed every 2 seconds:

```
⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭 · gemini 4s ⏳
```

- `⏺ N cnk` — count of live cnk subagents whose dispatch cwd matches this CC session.
- `<adapter> <wall> <phase>` — per agent: name, wall-clock since dispatch, current phase emoji.
  - `⏳` init — adapter starting up
  - `⚙` tool — outstanding tool call awaiting result
  - `💭` thinking — model generating
- `(silent Ns)` — appended when no JSONL events have been written for > 5s.

## Install

```bash
cd packages/cnk-statusline
npm link
which cnk-statusline   # ~/.nvm/.../bin/cnk-statusline
```

Add to `~/.claude/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "cnk-statusline",
    "refreshInterval": 2
  }
}
```

The `refreshInterval: 2` is important — without it, the line freezes when
the orchestrator is idle waiting on subagents (CC only re-runs the script
on conversation message updates by default).

## How it works

Reads two filesystem contracts written by the cnk daemon:

- `~/.cnk/cnk.db` (SQLite, opened read-only) — table `subagent_pids` lists
  live subagents (`subagent_id`, `pid`, `adapter`, `started_at`).
- `~/.cnk/subagents/<subagent_id>.jsonl` — first line is the
  `subagent_started` event with `cwd`; tail is scanned for phase
  classification.

`CNK_HOME` env var overrides the default `~/.cnk` location.

The package has zero source coupling to `@sanchaymittal/cnk` — it's a
read-only filesystem consumer of paths that cnk's daemon already writes.

## Limitations

- Cwd-scoped, not orchestrator-PID-scoped: two CC sessions in the same
  repo will see each other's subagents.
- `refreshInterval: 2` runs the script ~1800 times per active hour. ~25 ms
  per run; acceptable.
- Empty stdout when no matching subagents — does not interfere with other
  statusline scripts in a chain.
- v1 ships Claude Code only. Codex / Gemini / OpenCode tracked via
  upstream issues (no command-backed statusline primitive shipped yet).
  Antigravity uses a different primitive (VS Code `StatusBarItem`).

## Development

```bash
npm run -w @sanchaymittal/cnk-statusline test
npm run -w @sanchaymittal/cnk-statusline build
```

Manual smoke test:

```bash
echo '{"workspace":{"current_dir":"'"$PWD"'"}}' | \
  node packages/cnk-statusline/dist/cli.js
```

## Spec

`docs/superpowers/specs/2026-05-10-cnk-statusline-design.md`
