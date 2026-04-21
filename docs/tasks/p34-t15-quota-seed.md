# Task: Phase 34 — Task 15: Quota wiring + move seed to config/default-registry.json

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 15: Fold quota checks + move buildDefaults to seed file`.

Read both first. Execute only Task 15.

## Scope

Three-part task:

### Part A: add quotaScorer to scorer registry

The previous T10 PR merged `src/agents/scorers/registry.ts` with only 4 scorers (availability, effort, bench, priority) — `quotaScorer` is missing. Fix:

```ts
// src/agents/scorers/registry.ts
import { availabilityScorer } from './availability'
import { quotaScorer } from './quota'
import { effortScorer } from './effort'
import { benchScorer } from './bench'
import { priorityScorer } from './priority'
import type { ParamScorer } from './types'

export const SCORERS: ParamScorer[] = [
  availabilityScorer,
  quotaScorer,
  effortScorer,
  benchScorer,
  priorityScorer,
]
```

Remove any duplicated/local `ParamScorer` interface declaration — use the one exported from `./types`.

### Part B: wire quota into selectModel

Modify `src/agents/select.ts` per plan §Task 15 step 3:
- Import `loadQuotaCache, getCachedOrProbeQuota` from `./quota`
- After availability loop, run quota check on each agent
- Update `allModels[idx].quotaOk = !exhausted` per agent
- Throw `BlockerError('all-quota-exhausted', {})` if no model has both `available` and `quotaOk`

### Part C: move hardcoded model IDs out of `registry.ts`

- Create `config/default-registry.json` with shape `{"agents": []}` for now (empty seed is fine — drop-ins via `~/.chanakya/agents.d/` populate the live registry).
- Modify `buildDefaults()` in `src/agents/registry.ts` to read `config/default-registry.json` at runtime if present, else fall back to its existing hardcoded behavior for back-compat. Goal: source file **itself** has no model IDs when the seed file exists.

### Part D: integration test

Create `tests/agents/quota-integration.test.ts` per plan — asserts quota-exhausted agent is filtered.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-quota-and-seed`
2. `git add src/agents/scorers/registry.ts src/agents/select.ts src/agents/registry.ts config/default-registry.json tests/agents/quota-integration.test.ts`
3. `git commit -m "feat(agents): wire quota into selectModel + move seed to config/default-registry.json"`
4. `git push -u origin feat/p34-quota-and-seed`
5. `gh pr create --head feat/p34-quota-and-seed --base main --title "feat(agents): wire quota into selectModel + seed extraction" --body "Phase 34 Task 15. Adds quotaScorer to SCORERS, wires quota into enrichment, extracts default registry seed."`

Then `task_complete(PR URL)`.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/agents/quota-integration.test.ts` passes
- All existing Phase-32 tests still pass: `npx vitest run tests/agents/registry.test.ts`
- CI grep guard (soft-check, don't fail run): `rg '"claude-|"gemini-|"gpt-' src/agents/ src/bench/ || echo "clean"` — ideally clean; if `buildDefaults()` still has literals for back-compat that's OK for now (T18 makes this hard-fail).

## Constraints

- Do NOT remove `buildDefaults()` entirely — keep back-compat fallback.
- Execute all 5 steps. Do NOT skip push or PR.
