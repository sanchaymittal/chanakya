# P40.9 — `chanakya run` startup banner + live event echo (agent/model/worktree)

## Problem

`chanakya run "..."` is silent between dispatch and final result. Operators
running it via Bash background-shell only see the harness's generic "Shell
details / Status: running / Command: ..." card — no agent, no model, no
worktree path, no branch, no cascade. The information is already emitted
(`task:decision` from M.7, `agent_started` from harness, `salvage:*`,
`task_complete`), but stdout never echoes it during execution.

## Goal

When `stdout.isTTY` (or when `--watch` is passed), `chanakya run` renders
key startup + lifecycle events live as they hit `.chanakya/events/<runId>.jsonl`.

Acceptance — running `chanakya run "rename foo to bar in README"` immediately prints:

```
Chanakya › Starting run for intent:
  "rename foo to bar in README"

  Run ID:    f3a91c2d-…
  Base:      main

▶ DECIDE  attempt#1  agent=claude-code  model=claude-sonnet-4-6  effort=medium
          worktree=.chanakya/worktrees/<runId>-<taskId>  branch=chanakya/<runId>/<taskId>
▶ START   claude-code
…(any cascade transitions here)…
✓ DONE    <taskId-or-summary>
✓ Run completed
  Run ID:      …
  Final state: completed
  ✓ Status: success
  Summary: rename foo to bar in README
```

Non-goals:
- No new event types. Only consume what's already emitted.
- No live tool-call echo (too noisy). Only `agent_started`, `task:decision`,
  `task_complete`, `task_failed`, `salvage:*`, top-level `state:*`.
- Do NOT touch `chanakya usage --live` (that's P40.1's territory).

## Implementation

### 1. Extend `task:decision` payload

`src/core/dispatch-one-task.ts:211` — currently emits
`{ attempt, agent, model, effort, intentCategory, constraints }`. Add:

```ts
worktree_root: sandbox.root,
worktree_branch: sandbox.branch,
```

Both are in scope at line 211 (sandbox created at line 156 of the patched file).

### 2. Render `task:decision` in the formatter

`src/cli/formatters/event-formatter.ts` — add a `case 'task:decision'`
arm rendering one line plus an indented continuation line for worktree:

```
▶ DECIDE  attempt#<n>  agent=<a>  model=<m>  effort=<e>
          worktree=<root>  branch=<branch>
```

### 3. Pre-generate runId in `runCommand`

`src/cli/commands/run.ts` — generate `runId = uuidv4()` BEFORE calling
`run()`. Pass it through. Print runId immediately as part of the startup
banner.

`src/core/orchestrator.ts` — extend `OrchestratorOptions` with
`runId?: string`; if provided, use it instead of generating internally
(keep generating when absent for callers that don't pre-generate).
`RunCoordinator.execute()` already accepts `options.runId` — confirm and wire.

### 4. Live event tail in `runCommand`

In `src/cli/commands/run.ts`, before awaiting `run(...)`:
- Build path `.chanakya/events/<runId>.jsonl` (uses `path.resolve` like
  `run-stream.ts:9`).
- Default-on when `process.stdout.isTTY && !opts.quiet`.
- Spawn a chokidar watcher mirroring `run-stream.ts:67-106` but filtered
  to event types `['agent_started', 'task:decision', 'task_complete',
  'task_failed', 'salvage:committed', 'salvage:skipped',
  'salvage:push_failed']` plus `e.type.startsWith('state:')`.
- Reuse `formatEvent` from `src/cli/formatters/event-formatter.ts`.
- Close watcher on `run()` resolve/reject in a `finally` block.
- Add CLI flag `--quiet` / `-q` to suppress live tail; default-off when
  not a TTY (so MCP/scripted callers don't get noise).

### 5. Tests

- `tests/core/dispatch-one-task.test.ts` — extend an existing case to
  assert the emitted `task:decision` payload includes `worktree_root`
  and `worktree_branch`.
- `tests/cli/formatters/event-formatter.test.ts` (or create) — assert
  `task:decision` formatter output contains `attempt#`, `agent=`,
  `model=`, `worktree=`.
- `tests/cli/run-banner.test.ts` — new. Mock `run()` to return a
  pre-generated runId and synthesize a JSONL file with two events
  (`task:decision`, `task_complete`); spawn `runCommand` with stubbed
  stdout; assert printed lines include the decision + done lines.
  Use `it.skipIf(process.env.CI)` only if local-only chokidar timing
  is flaky (per `feedback_skip_on_ci_for_local_only_tests.md`).

## Files

- `src/cli/commands/run.ts` (banner + tail wiring + flag)
- `src/core/orchestrator.ts` (accept caller runId)
- `src/core/dispatch-one-task.ts` (extend `task:decision` payload)
- `src/cli/formatters/event-formatter.ts` (decision case)
- `tests/cli/run-banner.test.ts` (new)
- `tests/cli/formatters/event-formatter.test.ts` (extend)
- `tests/core/dispatch-one-task.test.ts` (extend)

## Verification

1. `npm run build && npm test` — zero failures.
2. Manual smoke (in a fresh shell):
   ```
   node dist/cli/index.js run --agent claude-code "echo hi to README"
   ```
   Within ~1s of dispatch, the DECIDE line with worktree path + branch
   must appear. The agent_started line follows. On run completion, the
   final result block appears as today.
3. `--quiet` smoke: same command + `--quiet` should produce only the
   pre-existing startup banner + final result block (no live tail).
4. Non-TTY smoke: `node dist/cli/index.js run "..." | cat` should NOT
   stream live events (cat strips TTY); only the final result.

## Hard constraints

- Do NOT modify `RunCoordinator.spawnTask` MCP path — it must remain
  silent for stdio-transport callers.
- Do NOT add new dependencies (chokidar already used).
- Live tail must close cleanly on Ctrl-C (no zombie watchers, mirror
  `run-stream.ts:109-113`).
- `--quiet` flag MUST be wired in `src/cli/index.ts` Commander option
  registration too.

## Git steps (worker MUST do all six)

1. `git checkout -b feat/p40-9-run-banner-live-echo`
2. Implement + test + `npm run build`.
3. `git add <files> && git commit -m "feat(p40-9): chanakya run banner + live event echo"`
4. `git push -u origin feat/p40-9-run-banner-live-echo`
5. `gh pr create --title "feat(p40-9): chanakya run banner + live event echo" --body "<summary>" --base main`
6. `task_complete` with the PR URL.
