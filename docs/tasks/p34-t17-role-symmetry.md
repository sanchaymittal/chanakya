# Task: Phase 34 — Task 17: Role-symmetry integration test

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 17: Role-symmetry + drop-in integration test`.

Read both first. Execute only Task 17.

## Scope

One test file, plus optional synthetic-agent fixtures if needed:
- `tests/integration/role-symmetry.test.ts` — test that when three synthetic agents (`alpha`, `beta`, `gamma`) are configured via `~/.chanakya/agents.d/*.json`, each can serve as the expert while the other two are candidates — cycling through all three role permutations. All three runs succeed.

`selectModel` is already on main (PR #97).

Copy test code verbatim from plan.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-role-symmetry-test`
2. `git add tests/integration/role-symmetry.test.ts`
3. `git commit -m "test(p34): three synthetic agents cycle through expert/subagent roles"`
4. `git push -u origin feat/p34-role-symmetry-test`
5. `gh pr create --head feat/p34-role-symmetry-test --base main --title "test(p34): three synthetic agents cycle through expert/subagent roles" --body "Phase 34 Task 17. Proves role symmetry: any coding CLI can play any role."`

Then `task_complete(PR URL)`.

## Verification

- `npx vitest run tests/integration/role-symmetry.test.ts` passes (at least 3 cycled iterations).

## Constraints

- Synthetic agent names only (`alpha`, `beta`, `gamma`) — NOT real vendor names.
- No modifications to source code in `src/` — this is a pure test.
- Execute all 5 steps. Do NOT skip push or PR.
