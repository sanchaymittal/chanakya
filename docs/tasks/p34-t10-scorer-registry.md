# Task: Phase 34 — Task 10: Scorer registry + getBenches glue

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 10: Scorer registry + integrated getBenches`.

Read both first. Execute only Task 10.

## Scope

Create two files:
- `src/agents/scorers/registry.ts` — `SCORERS: ParamScorer[]` array in order: availability, quota, effort, bench, priority (all already on main).
- `src/bench/index.ts` — `getBenches(provider, aliases, ttlHours)` function that consults cache + fills stale entries from provider + persists. Exports from `./cache` and `./types` for convenience.
- `tests/agents/scorers/registry.test.ts` — one case asserting the 5-scorer ordering.

Imports all 5 scorers from their respective files (all merged).

Copy code verbatim from plan.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-scorers-registry`
2. `git add src/agents/scorers/registry.ts src/bench/index.ts tests/agents/scorers/registry.test.ts`
3. `git commit -m "feat(scorers): registry ordering + getBenches cache glue"`
4. `git push -u origin feat/p34-scorers-registry`
5. `gh pr create --head feat/p34-scorers-registry --base main --title "feat(scorers): registry ordering + getBenches cache glue" --body "Phase 34 Task 10."`

Then `task_complete(PR URL)`.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/agents/scorers/registry.test.ts` passes

## Constraints

- NO model/agent id literals in new files.
- Execute all 5 steps. Do NOT skip push or PR.
