# Fix M.17 — expand FEATURE_BRANCH_RE to cover all conventional-commits types

## Problem

Reviewer flagged on PR #259 (cascade fix). `src/core/dispatch-one-task.ts:15` defines `FEATURE_BRANCH_RE = /^(feat|fix|chore|test|docs|refactor)\//`. Conventional Commits also defines `revert|perf|style|build|ci`. When a worker creates a branch like `revert/p39-foo`, M.13 detectWorkerBranch sees a non-match → falls back to UUID branch → `gh pr create --head <empty UUID>` fails harmlessly. Not destructive but coverage gap.

## Fix

In `src/core/dispatch-one-task.ts:15` (or wherever `FEATURE_BRANCH_RE` lives — `grep -n "FEATURE_BRANCH_RE\|SALVAGE_BRANCH_RE" src/core/`):

1. Expand the regex to include all Conventional Commits types:
   ```ts
   const FEATURE_BRANCH_RE = /^(feat|fix|chore|test|docs|refactor|revert|perf|style|build|ci)\//
   ```

2. Same expansion for `SALVAGE_BRANCH_RE` (added by M.22 PR #263) — keep them in sync.

3. Add a unit test in `tests/unit/coordinator-cascade.test.ts` (extend existing M.13 detectWorkerBranch tests) that asserts `revert/foo`, `perf/bar`, `style/baz`, `build/qux`, `ci/quux` all match (return the branch name) and a non-conventional `random/foo` does NOT match (return null/UUID-branch).

## Constraints

- Files in scope: `src/core/dispatch-one-task.ts`, `tests/unit/coordinator-cascade.test.ts`. NOTHING ELSE.
- Build clean. All existing tests pass.

## Git steps

1. `git checkout -b fix/p39-m17-feature-branch-regex`
2. Edit + test
3. `git add` only in-scope files
4. `git commit -m "fix(p39-m17): expand feature-branch regex to all conventional-commits types"`
5. `git push -u origin fix/p39-m17-feature-branch-regex`
6. `gh pr create --title "fix(p39-m17): expand feature-branch regex" --body "<short summary>"` (DASHES)
7. Call `task_complete(<PR URL>)`
