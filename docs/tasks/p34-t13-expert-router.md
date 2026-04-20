# Task: Phase 34 — Task 13: Expert router (subprocess spawn + recursion guard)

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 13: Expert router (subprocess spawn + recursion guard)`.

Read both first. Execute only Task 13.

## Scope

Create three files:
- `src/agents/router-expert.ts` — `ExpertConfig` interface, `askExpert(opts)` function. Spawns `chanakya run --agent <X> --model <Y> --skill model-router --timeout-ms <N>` with `CHANAKYA_EXPERT_ROUTER=1` env var. Parses JSON response `{agent, model, reason}`. Validates pick is in `candidates`. Iterates fallbacks on failure. Honors recursion guard (returns null if already running inside expert).
- `skills/model-router.md` — expert system prompt with stdin/stdout JSON contract as specified in plan.
- `tests/agents/router-expert.test.ts` — four cases per plan: recursion guard, valid JSON parse, candidate-validation drop, fallback chain.

Imports `EnrichedModel` from `./scorers/types`, `Decision` from `./decision-cache` (both on main).

Copy code verbatim from plan.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-router-expert`
2. `git add src/agents/router-expert.ts skills/model-router.md tests/agents/router-expert.test.ts`
3. `git commit -m "feat(agents): expert router subprocess spawn + recursion guard + fallbacks"`
4. `git push -u origin feat/p34-router-expert`
5. `gh pr create --head feat/p34-router-expert --base main --title "feat(agents): expert router subprocess spawn + recursion guard + fallbacks" --body "Phase 34 Task 13."`

Then `task_complete(PR URL)`.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/agents/router-expert.test.ts` — 4/4

## Constraints

- NO model/agent id literals in `src/agents/router-expert.ts` or `skills/model-router.md`. Expert agent/model come from config at runtime.
- Execute all 5 steps. Do NOT skip push or PR.
