# Task: Phase 34 — Task 2: ZeroevalProvider HTTP impl + recorded fixture

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 2: ZeroevalProvider HTTP impl + recorded fixture`.

Read both first. Execute only Task 2 exactly.

## Scope

Create four files:
- `tests/fixtures/zeroeval-benchmarks-coding.json` — captured via `curl https://api.zeroeval.com/stats/v1/benchmarks?category=coding` using env `$CHANAKYA_LLM_STATS_KEY` as Bearer token (already set in your env). If env is missing, skip live capture and use any small valid fixture matching the shape documented in the plan.
- `tests/fixtures/zeroeval-scores-sample.json` — captured via `curl https://api.zeroeval.com/stats/v1/scores?model_id=claude-opus-4-6`
- `src/bench/zeroeval-provider.ts` — `ZeroevalProvider implements BenchProvider`. Normalize scores: use `normalized_score` when present; else `score/max_score`; drop if out of [0,1].
- `tests/bench/zeroeval-provider.test.ts` — three vitest cases (stub global `fetch`, verify normalization + drop + listCategories).

Imports `BenchProvider`, `BenchProviderConfig`, `BenchRecord`, `CategoryScores` from `../src/bench/types` (on main).

Copy code verbatim from plan.

## Branch + PR + MUST complete these 5 steps

1. `git checkout -b feat/p34-zeroeval-provider`
2. `git add src/bench/zeroeval-provider.ts tests/bench/zeroeval-provider.test.ts tests/fixtures/zeroeval-*.json`
3. `git commit -m "feat(bench): ZeroevalProvider impl with recorded fixtures"`
4. `git push -u origin feat/p34-zeroeval-provider`
5. `gh pr create --head feat/p34-zeroeval-provider --base main --title "feat(bench): ZeroevalProvider impl with recorded fixtures" --body "Phase 34 Task 2."`

Then call `task_complete` with the PR URL.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/bench/zeroeval-provider.test.ts` — 3/3 pass

## Constraints

- Fixtures go under `tests/fixtures/` — that's the one place agent/model ids are allowed.
- NO model/agent id literals in `src/bench/zeroeval-provider.ts` source — category strings OK.
- Execute all 5 steps above. Do not skip push or PR creation.
