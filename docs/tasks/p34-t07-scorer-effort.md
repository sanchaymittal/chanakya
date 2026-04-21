# Task: Phase 34 — Task 7: EffortScorer

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 7: EffortScorer`.

Read both first. Execute only Task 7.

## Scope

Two files:
- `src/agents/scorers/effort.ts` — `effortScorer: ParamScorer`; returns `1 - |indexOf(m.effort) - indexOf(ctx.effort)| / 4`; null when ctx.effort missing.
- `tests/agents/scorers/effort.test.ts` — four cases per plan.

Imports `ParamScorer` from `./types` and `EFFORT_ORDER` from `../registry` — both on main.

Copy code verbatim.

## Branch + PR + MUST complete these 5 steps

1. `git checkout -b feat/p34-scorer-effort`
2. `git add src/agents/scorers/effort.ts tests/agents/scorers/effort.test.ts`
3. `git commit -m "feat(scorers): EffortScorer — linear distance across 5 tiers"`
4. `git push -u origin feat/p34-scorer-effort`
5. `gh pr create --head feat/p34-scorer-effort --base main --title "feat(scorers): EffortScorer — linear distance across 5 tiers" --body "Phase 34 Task 7."`

Then `task_complete(PR URL)`.

## Verification

- `npx vitest run tests/agents/scorers/effort.test.ts` — 4/4

## Constraints

- NO model/agent id literals in effort.ts.
- Execute all 5 steps. Do NOT skip push or PR.
