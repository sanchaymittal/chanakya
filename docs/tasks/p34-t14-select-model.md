# Task: Phase 34 — Task 14: selectModel composite + decision flow

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 14: selectModel composite + decision flow`.

Read both first. Execute only Task 14.

This is the integration task. All dependencies are merged to main:
- BenchProvider, BenchRecord (PR #79)
- Alias resolver (PR #83)
- BlockerError (PR #81)
- Bench cache (PR #85)
- Registry drop-in (PR #86)
- Scorer base (PR #87)
- Decision cache (PR #88)
- ZeroevalProvider (PR #89)
- Priority/Bench/Effort scorers (PR #90, #91, #93)
- Scorer registry + getBenches (PR #94)
- Expert router (PR #95)

## Scope

Create two files:
- `src/agents/select.ts` — `SelectOptions` interface, `scoreModel(m, ctx, weights)` helper, `selectModel(input, opts)` main entry. Flow: validate intent → check availability → enrich with bench data → score + rank → check decision-cache → ask expert (top 5) → fall back to deterministic top-1 if expert unreachable. Throws `BlockerError('no-agents-available')` if none available, `BlockerError('unknown-intent')` if intent not in config.
- `tests/agents/select.test.ts` — four vitest cases from plan:
  1. expert called once across 5 identical calls (decision-cache works)
  2. deterministic-fallback source when expert throws
  3. `no-agents-available` BlockerError
  4. `unknown-intent` BlockerError

Copy code verbatim from plan.

**Note on quota**: Task 14 leaves `quotaOk: true` as placeholder — Task 15 wires in actual quota checks. Don't prematurely add quota logic here.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-select-model`
2. `git add src/agents/select.ts tests/agents/select.test.ts`
3. `git commit -m "feat(agents): selectModel — expert-primary, cached by context hash, 3 blocker paths"`
4. `git push -u origin feat/p34-select-model`
5. `gh pr create --head feat/p34-select-model --base main --title "feat(agents): selectModel — expert-primary, cached by context hash, 3 blocker paths" --body "Phase 34 Task 14. Integration of scorers + decision-cache + expert-router."`

Then `task_complete(PR URL)`.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/agents/select.test.ts` — 4/4

## Constraints

- NO model/agent id literals in `src/agents/select.ts`.
- Execute all 5 steps. Do NOT skip push or PR.
