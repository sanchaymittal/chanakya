# Task: Phase 34 — Task 4: Alias resolution pipeline

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 4: Alias resolution pipeline`.

Read both first. Execute only Task 4 from the plan, exactly as specified. Do not start on other tasks.

## Scope (from plan)

Create two files only:

- `src/bench/resolve.ts` — `AliasStrategy` type, `AliasResolution` interface, async `resolveAlias(ourId, strategy, userAliases, probe)` function. Priority order: user file → exact → strip-prefix → strip-suffix → date-strip heuristic → null.
- `tests/bench/resolve.test.ts` — four vitest cases from the plan covering all five resolution sources.

Copy the code from the plan verbatim.

## Branch + PR

- Branch: `feat/p34-alias-resolve`
- Commit message: `feat(bench): alias resolution pipeline (user → exact → heuristic → null)`
- PR title: same as commit
- PR body: "Phase 34 Task 4. Self-contained; independent of BenchProvider (no cross-imports)."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/bench/resolve.test.ts` — 4/4 pass
- No other files modified

## Constraints

- NO model/agent id string literals in `src/bench/resolve.ts`. The test file may contain `'model-a'`, `'model-b'`, `'model-cheap'`, `'our-x'`, `'wrapper-model-a'` — those are synthetic, not real vendor IDs.
- Push branch early.
- When done, open PR and call `task_complete("PR opened: <url>")`.
