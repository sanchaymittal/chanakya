# Task: Phase 34 — Task 5: Registry agents.d drop-in

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 5: Registry extension + agents.d drop-in`.

Read both first. Execute only Task 5, exactly as specified.

## Scope

Modify `src/agents/registry.ts` and create `tests/agents/registry-dropin.test.ts`.

Changes to `src/agents/registry.ts`:
- Add `import type { AliasStrategy } from '../bench/resolve'` (already on main, PR #83 merged)
- Relax `RegistryModelEntry.intents` from fixed enum to `string[]`
- Add optional `benchAlias?: string` to `RegistryModelEntry`
- Add optional `aliasStrategy?: AliasStrategy` to `AgentConfig`
- Replace `MODELS_JSON_PATH` const with a function that honors `CHANAKYA_HOME` env var
- Add `AGENTS_D_PATH()` function
- Add `loadDropIns()` private function (reads `$CHANAKYA_HOME/agents.d/*.json`)
- Update `loadRegistry()` to merge base registry + drop-ins (drop-in wins by `name`)
- Leave `buildDefaults()` as-is for this task (Task 15 handles the seed-file migration)

Test: two cases per plan — drop-in appears in registry; drop-in coexists with seeds.

Copy code verbatim from plan.

## Branch + PR

- Branch: `feat/p34-registry-dropin`
- Commit: `feat(registry): agents.d/ drop-in + CHANAKYA_HOME override + Intent as string`
- PR title: same
- PR body: "Phase 34 Task 5. Agent drop-in mechanism. Depends on AliasStrategy from #83 (merged)."

## Verification

- `npm run build` — succeeds
- `npx vitest run tests/agents/registry-dropin.test.ts` — 2/2 pass
- Existing tests for `registry.ts` still pass
- No other files modified

## Constraints

- `buildDefaults()` keeps its existing hardcoded maps for now (Task 15 moves them).
- Push branch after first commit.
- Open PR + call `task_complete("PR opened: <url>")`.
