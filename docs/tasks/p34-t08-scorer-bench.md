# Task: Phase 34 — Task 8: BenchScorer

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 8: BenchScorer (intent→categories composite)`.

Read both first. Execute only Task 8.

## Scope

Two files:
- `src/agents/scorers/bench.ts` — `benchScorer: ParamScorer`; mean of `m.bench.categoryScores[cat]` for `cat in ctx.intentBenchCategories`; null when bench null, no categories match, or request empty.
- `tests/agents/scorers/bench.test.ts` — five cases per plan.

Imports `ParamScorer` from `./types` (on main).

Copy code verbatim.

## Branch + PR + MUST complete these 5 steps

1. `git checkout -b feat/p34-scorer-bench`
2. `git add src/agents/scorers/bench.ts tests/agents/scorers/bench.test.ts`
3. `git commit -m "feat(scorers): BenchScorer — mean of intent-mapped category scores"`
4. `git push -u origin feat/p34-scorer-bench`
5. `gh pr create --head feat/p34-scorer-bench --base main --title "feat(scorers): BenchScorer — mean of intent-mapped category scores" --body "Phase 34 Task 8."`

Then `task_complete(PR URL)`.

## Verification

- `npx vitest run tests/agents/scorers/bench.test.ts` — 5/5

## Constraints

- NO model/agent id literals in bench.ts.
- Execute all 5 steps. Do NOT skip push or PR.
