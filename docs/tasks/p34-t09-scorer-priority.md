# Task: Phase 34 — Task 9: PriorityScorer

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 9: PriorityScorer w/ predicates`.

Read both first. Execute only Task 9.

## Scope

Two files:
- `src/agents/scorers/priority.ts` — export `BLOCKLIST_THRESHOLD = -1000`, `matchRule(m, r)` with 8 predicates (agent, org, modelIdGlob, maxInputPricePerM, maxOutputPricePerM, open_weight, minContextWindow, modality), `priorityScorer: ParamScorer` summing matching rule `boost` values; null when no matches.
- `tests/agents/scorers/priority.test.ts` — three cases per plan.

Imports `ParamScorer`, `PriorityRule`, `EnrichedModel` from `./types` (on main).

Copy code verbatim.

## Branch + PR + MUST complete these 5 steps

1. `git checkout -b feat/p34-scorer-priority`
2. `git add src/agents/scorers/priority.ts tests/agents/scorers/priority.test.ts`
3. `git commit -m "feat(scorers): PriorityScorer with 8-predicate rules + blocklist"`
4. `git push -u origin feat/p34-scorer-priority`
5. `gh pr create --head feat/p34-scorer-priority --base main --title "feat(scorers): PriorityScorer with 8-predicate rules + blocklist" --body "Phase 34 Task 9."`

Then `task_complete(PR URL)`.

## Verification

- `npx vitest run tests/agents/scorers/priority.test.ts` — 3/3

## Constraints

- NO model/agent id literals in priority.ts. Test file may use synthetic ids like `a1`, `m-cheap`.
- Execute all 5 steps. Do NOT skip push or PR.
