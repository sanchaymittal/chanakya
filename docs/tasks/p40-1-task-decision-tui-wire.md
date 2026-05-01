# P40.1 — Wire `task:decision` events into codeburn TUI live view

## Problem

Two pieces shipped in the p39 wave but were never connected:

- **M.7 (#272)** — emits `task:decision` events when scorers select an agent/model.
- **M.4 (#270)** — codeburn-inspired TUI (`chanakya usage` redesign) renders historical token burn.

Today, no surface in chanakya shows decision events live. Operators still
hand-roll `tail -f .chanakya/events/*.jsonl | jq` to watch dispatch decisions.
The TUI is the natural home for this, since it's already React-Ink and already
streams from the SQLite/event store.

## Goal

When the user runs `chanakya usage` (or a new `--live` flag if needed), a new
panel renders the most recent `task:decision` events alongside the existing
token-burn panel. The panel updates as new events land.

Acceptance:
- Run a real `chanakya run "..."` in one shell.
- In another shell, run `chanakya usage --live` (flag name TBD by implementer
  — default behavior may be to live-tail when stdout is a TTY).
- Within a few seconds of the run starting, the decision panel shows: agent
  selected, model selected, effort tier, scorer breakdown summary, runId.
- When run completes, the panel freezes the last decision visible.

Non-goals:
- No new persistence layer. Read what M.7 already writes.
- No redesign of the existing token-burn panel. Add alongside.
- No new event types. Only consume `task:decision`.

## Files (likely — verify before edit)

- M.7 producer side: search `git log -p --grep "p39-m7"` to find the decision-event emission point. Likely under `src/agents/` (scorer pipeline) or `src/observability/`.
- M.4 consumer side: `src/cli/usage.ts` (or whatever the M.4 PR introduced — `git show 270 --stat` will list).
- Event store reader: probably `src/events/` — reuse, do NOT duplicate.

The implementer is expected to read `git show 272 --stat` and `git show 270 --stat` first, then locate the seam.

## Verification

- `npm run build && npm test` — zero failures.
- Manual smoke:
  ```bash
  # Terminal A
  chanakya usage --live   # or whichever invocation
  # Terminal B
  chanakya run "rename foo to bar in README"
  ```
- Within 5s of dispatch, Terminal A shows the decision panel updating.
- Snapshot test or integration test added under `tests/` covering the live-tail wiring (mock event store; assert the panel re-renders on new events).

## Hard constraints

- Stay inside `src/cli/`, `src/observability/`, `src/events/`, and tests. Do NOT modify scorer logic, dispatch logic, or anything in `src/core/`.
- No new dependencies. React-Ink + ink-table (already used by M.4) only.
- Live-tail must back off gracefully on SIGINT — no zombie tail processes (relevant per P40.4).

## Git steps (worker MUST do all five)

1. `git checkout -b feat/p40-1-task-decision-tui-wire`
2. Implement + test.
3. `git add <files> && git commit -m "feat(p40-1): wire task:decision events into codeburn TUI live view"`
4. `git push -u origin feat/p40-1-task-decision-tui-wire`
5. `gh pr create --title "feat(p40-1): wire task:decision events into codeburn TUI" --body "<summary>" --base main`
6. `task_complete` with the PR URL.
