# Task: Phase 34 — Task 6: ParamScorer types + availability + quota

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 6: ParamScorer types + AvailabilityScorer + QuotaScorer`.

Read both first. Execute only Task 6, exactly as specified.

## Scope

Create four files only:
- `src/agents/scorers/types.ts` — `HARD_FILTER_WEIGHT` const, `EnrichedModel` interface, `SelectionCtx` interface, `PriorityRule` interface, `ParamScorer` interface.
- `src/agents/scorers/availability.ts` — `availabilityScorer` ParamScorer impl (hard filter).
- `src/agents/scorers/quota.ts` — `quotaScorer` ParamScorer impl (hard filter).
- `tests/agents/scorers/hard-filters.test.ts` — two cases per plan.

Imports `BenchRecord` from `../../bench/types` (on main) and `RegistryModelEntry` from `../registry` (will pick up whatever shape is on main).

Copy code verbatim from plan.

## Branch + PR

- Branch: `feat/p34-scorer-base`
- Commit: `feat(scorers): ParamScorer types + availability + quota hard filters`
- PR title: same
- PR body: "Phase 34 Task 6. ParamScorer interface + two hard-filter scorers."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/agents/scorers/hard-filters.test.ts` — 2/2 pass
- No other files modified

## Constraints

- NO model/agent id string literals in any scorer file.
- Push branch after first commit.
- Open PR + call `task_complete("PR opened: <url>")`.
