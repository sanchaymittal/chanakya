# Task: Phase 34 — Task 11: Decision cache

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 11: Decision cache`.

Read both first. Execute only Task 11, exactly as specified.

## Scope

Create two files only:
- `src/agents/decision-cache.ts` — `Decision` interface, `DecisionCache` type, `hashContext(obj)`, `loadDecisions`, `saveDecisions`, `putDecision(key, decision)`, `getFreshDecision(key, ttlHours)`. Uses `node:crypto` sha256 + canonical JSON ordering for stable key hashing. Honors `CHANAKYA_HOME` env var.
- `tests/agents/decision-cache.test.ts` — three cases per plan (stable hash, cache hit inside TTL, null after TTL).

Standalone — no imports from other Phase 34 files.

Copy code verbatim from plan.

## Branch + PR

- Branch: `feat/p34-decision-cache`
- Commit: `feat(agents): decision cache with stable context hashing`
- PR title: same
- PR body: "Phase 34 Task 11. Standalone decision cache. Stable sha256 hash via canonical JSON."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/agents/decision-cache.test.ts` — 3/3 pass
- No other files modified

## Constraints

- NO model/agent id string literals in `src/agents/decision-cache.ts`.
- Push branch after first commit.
- Open PR + call `task_complete("PR opened: <url>")`.
