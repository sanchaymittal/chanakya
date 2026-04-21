# Task: Phase 34 — Task 12: Blockers module

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 12: Blockers module`.

Read both first. Execute only Task 12 from the plan, exactly as specified. Do not start on other tasks.

## Scope (from plan)

Create two files only:

- `src/agents/blockers.ts` — `BlockerCode` union (7 codes), `BlockerError extends Error` with `code` + `ctx` properties, internal `MESSAGES` formatter map. Messages exactly as specified in spec §Blockers.
- `tests/agents/blockers.test.ts` — two vitest cases (one formatted message check, one exhaustive code check).

Copy code from plan verbatim.

## Branch + PR

- Branch: `feat/p34-blockers`
- Commit message: `feat(agents): BlockerError class with seven typed blocker codes`
- PR title: same as commit
- PR body: "Phase 34 Task 12. Seven blocker codes per spec §Blockers. Self-contained module."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/agents/blockers.test.ts` — 2/2 pass
- No other files modified

## Constraints

- NO model/agent id string literals in `src/agents/blockers.ts`. Error messages reference `~/.chanakya/` paths and `$CHANAKYA_LLM_STATS_KEY` env var only.
- Push branch early.
- When done, open PR and call `task_complete("PR opened: <url>")`.
