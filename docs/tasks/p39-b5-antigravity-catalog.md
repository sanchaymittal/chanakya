# Fix B.5 — Move antigravity probe string into catalog

## Problem

`src/agents/registry.ts:211` contains:

```ts
checkAvailable: entry.name === 'antigravity' ? 'ag chat --help' : entry.checkAvailable
```

This conflicts with the catalog at `src/agents/catalog.ts:70` which still says `'ag --version'`. The override exists because `ag --version` does not probe the sidecar correctly (see memory `feedback_antigravity_availability_probe.md`), but hardcoding the swap by `entry.name` violates the "no agent literals in src" rule (memory `feedback_chanakya_agnostic.md`) and creates a confusing two-source-of-truth situation.

## Fix

1. Edit `src/agents/catalog.ts:70` so the antigravity entry's `checkAvailable` is the correct string `'ag chat --help'`.
2. Delete the conditional swap in `src/agents/registry.ts:211`. The line should become a plain `checkAvailable: entry.checkAvailable`.
3. Verify no other `entry.name === ...` literal swaps remain in `src/agents/registry.ts`. If any do, file follow-ups (don't fix them in this PR).
4. Add or update a unit test in `tests/agents/registry-dropin.test.ts` (or a new test) that:
   - Asserts the antigravity catalog entry's `checkAvailable` ends up as `'ag chat --help'`.
   - Asserts no per-agent override happens in `registerCatalog` (i.e. catalog values pass through verbatim).

## Constraints

- Files in scope: `src/agents/catalog.ts`, `src/agents/registry.ts`, `tests/agents/registry-dropin.test.ts` (or a new tests file).
- Do not touch the agent runtime classes.
- Run `npm run build && npm test`.

## Git steps

1. `git checkout -b fix/p39-b5-antigravity-catalog`
2. Edit + tests
3. `git add` in-scope files
4. `git commit -m "fix(p39/b5): move antigravity probe to catalog, drop registry hardcode"`
5. `git push -u origin fix/p39-b5-antigravity-catalog`
6. `gh pr create --title "fix(p39/b5): antigravity probe in catalog" --body "<scope + memory ref>"`
7. `task_complete` with PR URL
