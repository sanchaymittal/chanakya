# Fix B.2 — Stale 'expert' references after F-05 router removal

## Problem

p39/f02 removed the expert-router code path but left dangling references that are misleading and type-unsafe.

## Files + sites

- `src/agents/blockers.ts:6` — enum value `'expert-and-deterministic-both-fail'`
- `src/agents/blockers.ts:15` — message text `"blocker: expert unreachable AND no candidate survived hard filters"`
- `src/agents/select.ts:129` — throw site that uses the dead-named blocker
- `tests/agents/blockers.test.ts:13` — references blocker name
- `tests/agents/select.test.ts:260` — asserts on blocker code
- `skills/model-router.md` — entire file documents the deleted expert prompt
- `tests/unit/decision-cache-invalidation.test.ts:128,149,253,269` — `source: 'expert' as const` (violates `Decision.source: 'deterministic-fallback'` literal type; passes only because SWC strips assertions)
- `tests/agents/decision-cache.test.ts:26,34` — same pattern

## Fix

1. Rename the blocker enum value to `'no-candidate-survived-filters'` (or similarly descriptive) and update the error message text to drop the "expert" reference.
2. Update all test fixtures that use `source: 'expert' as const` to use `'deterministic-fallback'` (the only valid value now). If a test is asserting on the historical "expert" branch and that branch no longer exists, either delete the test or rewrite it to exercise the deterministic-fallback path.
3. Decide what to do with `skills/model-router.md` — either:
   - Delete it entirely if no router/model-routing skill is needed.
   - Rewrite it to reflect the current scorer-ensemble architecture (see `src/agents/scorers/registry.ts` and `docs/architecture.md`).
4. Verify no other repo file mentions "expert-and-deterministic-both-fail" or the old expert prompt. `grep -r "expert-and-deterministic" .` should return nothing post-fix.

## Constraints

- Do not touch unrelated source. Files in scope: `src/agents/blockers.ts`, `src/agents/select.ts`, `tests/agents/blockers.test.ts`, `tests/agents/select.test.ts`, `tests/unit/decision-cache-invalidation.test.ts`, `tests/agents/decision-cache.test.ts`, `skills/model-router.md`.
- Run `npm run build && npm test` before push. All tests must pass.

## Git steps

1. `git checkout -b fix/p39-b2-expert-cleanup`
2. Apply edits
3. `git add` only in-scope files
4. `git commit -m "fix(p39/b2): drop stale expert refs from blockers + tests + skill"`
5. `git push -u origin fix/p39-b2-expert-cleanup`
6. `gh pr create --title "fix(p39/b2): drop stale expert refs" --body "<scope + grep evidence>"`
7. `task_complete` with PR URL
