# Fix M.22 — M.3 salvage path uses unguarded commitAll (CRITICAL)

## Problem

PR #259 (`fix(p39-m12m13m14): cascade-regression triple fix`) added `commitAllowlisted` and replaced the destructive `commitAll` only in the **M.1 implicit-complete** path. The **M.3 salvage** path in `src/core/dispatch-one-task.ts` (`_trySalvage` function) still calls `sandbox.commitAll()` unconditionally.

When a worker times out without `task_complete` AND has any uncommitted changes anywhere in its worktree, `_trySalvage` commits EVERYTHING in the worktree — including unrelated edits like `CLAUDE.md`. Observed live on PR #261 (closed): M.20+M.21 worker timed out → M.3 salvage fired → committed `CLAUDE.md +2/-125` along with stray edits → garbage PR with title `chanakya: root [salvaged]` and the chanakya UUID branch.

Additionally, M.13's `detectWorkerBranch` did NOT save us because the worker exited on the chanakya UUID auto-branch (never `git checkout -b`'d to a feat/fix/* branch). Salvage should refuse when there's no real feature branch.

## Fix

In `src/core/dispatch-one-task.ts` `_trySalvage` function:

1. **Refuse to salvage when worker is on the chanakya UUID auto-branch.** Read `git branch --show-current` from the sandbox; if the branch matches the chanakya UUID pattern (`^chanakya/[0-9a-f-]+/[0-9a-f-]+$`) OR doesn't match any conventional-commits prefix (`^(feat|fix|chore|test|docs|refactor|revert|perf|style|build|ci)/`), do NOT salvage. Return null + emit a structured event `salvage:skipped` with reason `no-feature-branch`.

2. **When salvage IS legitimate** (worker is on a real feature branch with uncommitted changes), use `commitAllowlisted(paths, message)` instead of `commitAll`. Where does the allowlist come from? Pick the simplest viable option:
   - **Preferred**: derive the allowlist from the brief at `docs/tasks/<task-name>.md` if the dispatch input includes a brief path. Parse the "Files in scope" or "allowlist" section.
   - **Fallback**: derive from `git diff --name-only HEAD~1..HEAD` on the worker's branch (any files the worker already committed) — assume those define the scope; OOS dirty files are anything else.
   - **Simplest**: refuse to salvage uncommitted changes entirely. Only salvage if the worker has `git push`ed a branch with commits already (per `Sandbox.hasCommitsBeyondBase()`); just push + open PR with no extra commit. If only uncommitted changes and no commits, emit `salvage:skipped` with reason `no-commits-and-no-allowlist`.

   Pick whichever you can justify with current state. The simplest path is acceptable as long as the destructive `commitAll --allow-empty` is never reached on the salvage code path.

3. **Emit explicit telemetry**:
   - `salvage:skipped` event when refusing (with reason).
   - `salvage:committed` event when actually committing (with file list).
   - Update existing `task_complete:source=salvaged` to include the file list and branch name in payload.

## Tests

In `tests/unit/coordinator-cascade.test.ts` (extend the existing M.3 salvage tests):

1. **M.22 UUID-branch refusal**: simulate worker exit on `chanakya/<runId>/<taskId>` branch with uncommitted changes (any files). Assert `_trySalvage` does NOT commit, does NOT push, returns null, and emits `salvage:skipped` with reason `no-feature-branch`.
2. **M.22 OOS-file refusal**: simulate worker on `feat/foo` branch with edits to both `feat/foo`-scoped files and unrelated CLAUDE.md. Assert `_trySalvage` either (a) refuses with `salvage:skipped` AND no commit, OR (b) calls `commitAllowlisted` which throws on the OOS file. EITHER outcome is acceptable as long as no destructive commit happens.
3. **M.22 legitimate salvage**: simulate worker on `feat/foo` with only in-scope dirty files (or already-committed work). Assert salvage succeeds and emits `task_complete:source=salvaged` with the correct branch + file list.
4. **Existing M.3 salvage happy-path test**: must still pass.

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `src/core/dispatch-one-task.ts`, `src/runtime/sandbox.ts` (only if a new helper is needed), `tests/unit/coordinator-cascade.test.ts`.
- Do NOT modify `src/runtime/harness.ts` — M.1 implicit-complete path is already fixed by M.14, leave it alone.
- DO NOT touch `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `README.md`, any workflow file, or any other test file.
- Backward-compat: existing public APIs of `Sandbox` / `dispatchOneTask` stay backward-compatible.
- Run `npm run build && npm test` before push. Aim for 687+ pass / 0 fail (current main has 687 pass after #262 merge).

## Git steps

1. `git checkout -b fix/p39-m22-salvage-allowlist`
2. Implement + tests
3. `git add` ONLY the in-scope files
4. `git commit -m "fix(p39-m22): salvage path UUID-branch refusal + commitAllowlisted (no more CLAUDE.md destruction)"`
5. `git push -u origin fix/p39-m22-salvage-allowlist`
6. `gh pr create --title "fix(p39-m22): salvage path no-destructive-commit" --body "<task summary + #261 disaster reference>"` — title MUST use dashes (lint regex)
7. Call `task_complete(<PR URL>)` — even if PR was created earlier in the run

If anything blocks (test failure you can't safely fix, missing context, ambiguous existing behavior), call `task_failed("<one-line reason>")`. Do NOT edit out-of-scope files.

**You are running in an isolated git worktree via Agent tool. Pull main into your worktree if needed (current main is at the post-#262 commit including B.5.1).**
