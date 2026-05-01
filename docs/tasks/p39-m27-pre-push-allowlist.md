# Fix M.27 — Pre-push allowlist enforcement (worker scope-adherence)

## Problem

Per memory `feedback_opencode_oos_file_scope_creep.md`, opencode workers (and others) often modify files outside the brief's "Files in scope" allowlist. M.14 added `commitAllowlisted` for the implicit-complete path, but workers that commit themselves (the normal happy path) bypass it. Need scope enforcement at push time.

## Fix

1. Add a new method to `src/runtime/sandbox.ts`:

   ```ts
   pushWithAllowlist(branch: string, allowlist: string[]): Promise<string>
   ```

   Logic:
   - Run `git diff --name-only main..HEAD` (or use the sandbox's base branch)
   - For each file in the diff, check if it matches any path in `allowlist` (exact match OR `path/` prefix for directories)
   - If ANY file is OOS → throw `Error('pushWithAllowlist: out-of-scope files: <list>')` and DO NOT push
   - Otherwise fall through to existing `git push` logic

2. The existing `push()` method stays for callers that don't want allowlist enforcement. New name makes the intent explicit at the call site.

3. Update `_trySalvage` in `src/core/dispatch-one-task.ts` (M.3 path) to use `pushWithAllowlist` if a brief allowlist is available; fall back to existing behavior otherwise.

4. (Future / M.27.1) wire harness to read the brief's "Files in scope" section and pass to dispatch-one-task. Out of scope for this PR — leave a TODO.

## Tests

In `tests/unit/sandbox.test.ts` (extend), assert:
- `pushWithAllowlist` with all-in-scope files → succeeds, pushes.
- `pushWithAllowlist` with one OOS file → throws with the OOS file in the message, does NOT push (verify via spy on the underlying push helper).
- Empty allowlist → throws on any dirty file.

## Constraints

- Files in scope: `src/runtime/sandbox.ts`, `tests/unit/sandbox.test.ts`. NOTHING ELSE.
- Backward-compat: existing `push()` stays unchanged.
- Build clean. Existing tests pass.

## Git steps

1. `git checkout -b feat/p39-m27-pre-push-allowlist`
2. Implement + tests
3. `git add` only in-scope files
4. `git commit -m "feat(p39-m27): Sandbox.pushWithAllowlist refuses OOS files at push time"`
5. `git push -u origin feat/p39-m27-pre-push-allowlist`
6. `gh pr create --title "feat(p39-m27): pre-push scope allowlist" --body "<short>"` (DASHES)
7. `task_complete(<PR URL>)`
