# Fix M.20 + M.21 — Skip CI-environment-specific test failures

## Problem

After M.15 (PR #260) dropped `continue-on-error: true` from `.github/workflows/test.yml`, two pre-existing classes of test failures became visible. Both pass locally; both fail only in the GitHub Actions environment. **Per user direction (2026-05-01): skip these tests on CI rather than working around CI quirks in production code.**

### M.20 — sandbox tests fail on detached-HEAD CI

`actions/checkout@v4` checks out a detached HEAD, so the local ref `main` does not exist. `src/runtime/sandbox.ts:19`'s `git worktree add ... main` fails with `fatal: invalid reference: main`. 9 tests affected:
- `tests/unit/sandbox.test.ts` (4 tests)
- `tests/integration/multi-agent-dag.test.ts` (4 tests)
- `tests/integration/spawn-gemini.test.ts` (1 test)

Production path always runs against checked-out branch — no real bug.

### M.21 — `chanakya replay <bogus-uuid>` exit code

`tests/cli/replay.test.ts:30` asserts exit 0 for a non-existent run; CLI returns 4 in CI. May be a cwd / env diff. Investigate before deciding skip vs fix.

## Fix

### M.20 — skip-on-CI

For each affected test file, wrap the failing tests with `it.skipIf(process.env.CI === 'true')(...)` (vitest 1.x API), OR wrap the whole `describe` block:

```ts
describe.skipIf(process.env.CI === 'true')('Sandbox.create', () => {
  // ... existing tests ...
})
```

Add a one-line comment above the wrapper:

```ts
// Skipped on CI (detached-HEAD checkout): requires local 'main' ref; covered locally.
```

If most tests in a file can run on CI but only some fail in detached-HEAD, scope the skip to only the failing test(s) — don't blanket-skip when not necessary.

### M.21 — investigate then skip or fix

1. Read `tests/cli/replay.test.ts:30` AND `src/cli/commands/replay.ts` to understand the contract.
2. Reproduce locally (it currently passes — try setting `CI=true npm test` to see if it surfaces).
3. **If the failure is purely CI-cwd-related** (e.g. test runs from a different working directory): wrap with `it.skipIf(process.env.CI === 'true')(...)` + comment.
4. **If it's a real CLI bug** (replay handler returns wrong exit code for missing run): fix the CLI handler. Most chanakya CLI commands use exit 0 for "nothing to do", exit 1 for errors — check `status.ts` / `usage.ts` for prior art.

Pick whichever path you can justify with the local repro. Don't skip a test that masks a real bug.

## Tests

After the change, run `CI=true npm test` locally. Expected: 0 failing tests (skipped tests count as skipped, not failing).

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `tests/unit/sandbox.test.ts`, `tests/integration/multi-agent-dag.test.ts`, `tests/integration/spawn-gemini.test.ts`, `tests/cli/replay.test.ts`, `src/cli/commands/replay.ts` (only if M.21 turns out to be a real CLI bug).
- DO NOT modify `src/runtime/sandbox.ts` for M.20 — the production code stays as-is per user direction.
- Run `npm run build && CI=true npm test` before push. The CI=true env var triggers the skip guards.

## Git steps

1. `git checkout -b test/p39-m20m21-ci-skip-or-fix`
2. Implement
3. `git add` only in-scope files
4. `git commit -m "test(p39-m20m21): skip CI-only failing sandbox+replay tests"`
5. `git push -u origin test/p39-m20m21-ci-skip-or-fix`
6. `gh pr create --title "test(p39-m20m21): skip CI-only failing tests" --body "<task summary>"` — title MUST use dashes (lint regex)
7. Call `task_complete(<PR URL>)`

If M.21 turns out to be a real CLI bug and gets fixed (not skipped), the commit subject should be `fix(p39-m20m21): skip sandbox CI tests + fix replay exit code` instead.
