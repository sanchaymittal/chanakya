# Task: Phase 34 — Task 18: CI grep guard + wire selectAgent() + update spawn-agent skill

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 18: CI grep guard + wire selectAgent() + skills doc update`.

Read both first. This is the **final Phase 34 task**.

## Scope

Three-part task:

### Part A: CI grep guard test

Create `tests/ci/no-id-literals.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'

describe('CI guard — no agent/model id literals in source', () => {
  it('finds zero matches in src/agents and src/bench', () => {
    const cmd = 'rg -n \'"(claude-|gemini-|gpt-|antigravity-|opencode-|codex-|cursor-)\' src/agents/ src/bench/ || true'
    const out = execSync(cmd).toString().trim()
    expect(out).toBe('')
  })
})
```

If the test fails when first run, scan source files and scrub any remaining IDs into config or comments. Exception: `test/fixtures/` and `tests/` are allowed.

If src has legitimate references, allow-list by moving to config or adding a specific `// CI-allow-literal` escape-hatch comment and expanding the regex to `grep -v`. Prefer scrubbing over escape-hatching.

### Part B: Wire selectAgent()

Modify `src/agents/index.ts`:

- Find the existing selection code path (likely `selectAgent()` or similar) that maps requested agent/model to a concrete `{agent, model}` pair when user passed `--agent` and `--model`
- When both flags are NOT passed, call `selectModel(ctx)` from `./select.ts` and use the returned decision
- Preserve existing override behavior — if either flag passed, short-circuit and use it

Read existing `src/agents/index.ts` first to understand the exact shape before editing.

### Part C: Update `skills/spawn-agent.md`

Remove any hardcoded model IDs from the skill doc. Replace with:

```
To see the live agent/model catalog for your environment, run:
    chanakya list                 # all available models
    chanakya list --intent coding --effort medium    # filter

For autonomous selection (recommended):
    chanakya select --intent <s> --effort <s>
```

Leave the rest of the skill intact.

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-wire-and-guard`
2. `git add src/agents/index.ts tests/ci/no-id-literals.test.ts skills/spawn-agent.md`
3. `git commit -m "feat(p34): wire selectAgent → selectModel, ship CI grep guard, update spawn-agent skill"`
4. `git push -u origin feat/p34-wire-and-guard`
5. `gh pr create --head feat/p34-wire-and-guard --base main --title "feat(p34): wire selectAgent → selectModel + CI grep guard" --body "Phase 34 final task. Wires autonomous selection into the existing harness path and guards against future model-id leakage into source code."`

Then `task_complete(PR URL)` with a one-line note mentioning Phase 34 complete.

## Verification

- `npm run build` succeeds
- `npm test` — full suite green (all Phase 34 tasks' tests + existing suite)
- `npx vitest run tests/ci/no-id-literals.test.ts` green

## Constraints

- If the CI guard test fails on the first run, scrub IDs — do not add a blanket allowlist
- selectAgent wiring must preserve override behavior
- Execute all 5 steps. Do NOT skip push or PR.
