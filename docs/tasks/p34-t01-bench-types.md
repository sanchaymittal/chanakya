# Task: Phase 34 — Task 1: BenchProvider types

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 1: BenchProvider interface + types`.

Read both first. Execute only Task 1 from the plan, exactly as specified. Do not start on other tasks.

## Scope (from plan)

Create two files only:

- `src/bench/types.ts` — `CategoryScores`, `BenchRecordMeta`, `BenchRecord`, `BenchProviderConfig`, `BenchProvider` interface. No runtime code, types + interface only.
- `tests/bench/types.test.ts` — three vitest cases as written in the plan: CategoryScores in [0,1], BenchRecord shape, BenchProvider minimal impl.

Copy the code from the plan verbatim unless the project's import paths differ — in which case match the project.

## Branch + PR

- Branch: `feat/p34-bench-types`
- Commit message: `feat(bench): BenchProvider interface + BenchRecord types`
- PR title: same as commit
- PR body: "Phase 34 Task 1. Self-contained types module. No runtime code."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/bench/types.test.ts` — 3/3 pass
- No other files in the repo modified

## Constraints

- NO model/agent id string literals anywhere in `src/bench/types.ts` — types only.
- Push branch early (after first commit) so work is preserved if the run cuts off.
- When done, open PR against `main` and call `task_complete("PR opened: <url>")`.
