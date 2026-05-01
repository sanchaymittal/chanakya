# Fix M.11 — Salvage push partial-failure orphan handling

## Problem

Reviewer-flagged on PR #259 (low severity). `src/core/dispatch-one-task.ts` `_trySalvage` (post-M.22 update at `src/core/dispatch-one-task.ts:282-316` ish): if `commitAllowlisted` succeeds but the subsequent `push` fails (network blip), the catch returns `null`, the cascade falls through to next agent, and the local commit on the dead branch is abandoned. Currently `console.error` logs it. No retry, no structured event for salvage operators.

## Fix

In `_trySalvage`:

1. When push fails, retry exactly ONCE after a 1s sleep (network blip self-heal). Use `setTimeout` + Promise wrapper.
2. If second push also fails, emit a structured event `salvage:push_failed` with payload `{ taskId, branch, commitSha, error: <message> }`. The local commit SHA is recoverable via `git rev-parse HEAD` in the worktree.
3. Update existing console.error to also include the recovered commit SHA so operators can manually `git fetch <worktree> <commitSha>` if needed.

## Tests

Extend `tests/unit/coordinator-cascade.test.ts`:
- Simulate `sandbox.push` throwing on first call, succeeding on second → assert `_trySalvage` returns the salvaged success (no orphan).
- Simulate `sandbox.push` throwing on both calls → assert `salvage:push_failed` event emitted with the correct payload and `_trySalvage` returns null.

## Constraints

- Files in scope: `src/core/dispatch-one-task.ts`, `tests/unit/coordinator-cascade.test.ts`.
- Do NOT modify `src/runtime/sandbox.ts` for retry logic — keep it in dispatch-one-task.
- Backward-compat: existing M.22 guards stay intact.

## Git steps

1. `git checkout -b fix/p39-m11-salvage-push-retry`
2. Implement + tests
3. `git add` only in-scope files
4. `git commit -m "fix(p39-m11): salvage push 1-retry + structured push_failed event"`
5. `git push -u origin fix/p39-m11-salvage-push-retry`
6. `gh pr create --title "fix(p39-m11): salvage push retry + telemetry" --body "<short>"` (DASHES)
7. `task_complete(<PR URL>)`
