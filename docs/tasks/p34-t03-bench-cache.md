# Task: Phase 34 — Task 3: Bench cache with TTL

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 3: Bench cache with TTL`.

Read both first. Execute only Task 3, exactly as specified.

## Scope

Create two files only:
- `src/bench/cache.ts` — `BenchCache` type, `loadBenchCache`, `saveBenchCache`, `isFresh` functions. Honors `CHANAKYA_HOME` env var.
- `tests/bench/cache.test.ts` — four vitest cases from plan.

Imports `BenchRecord` from `../src/bench/types` (already on main, PR #79 merged).

Copy code verbatim from plan.

## Branch + PR

- Branch: `feat/p34-bench-cache`
- Commit: `feat(bench): cache with TTL at ~/.chanakya/bench-cache.json`
- PR title: same
- PR body: "Phase 34 Task 3. Depends on BenchRecord from #79 (merged)."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/bench/cache.test.ts` — 4/4 pass
- No other files modified

## Constraints

- NO model/agent id string literals in `src/bench/cache.ts`.
- Push branch after first commit.
- Open PR + call `task_complete("PR opened: <url>")` when done.
