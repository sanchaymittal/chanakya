# Fix M.20 + M.21 — CI detached-HEAD sandbox + replay exit code

## Problem

After M.15 (PR #260) dropped `continue-on-error: true` from `.github/workflows/test.yml`, two pre-existing classes of test failures became visible. Both must be fixed before any further B-task PR can merge with green CI.

### M.20 — Sandbox.create fails on detached-HEAD CI

GitHub Actions `actions/checkout@v4` with default depth checks out a detached HEAD, so the local ref `main` does not exist. `src/runtime/sandbox.ts:19` runs:

```ts
execFileSync('git', ['worktree', 'add', root, '-b', branch, baseBranch /* default 'main' */], ...)
```

`baseBranch = 'main'` fails on CI with `fatal: invalid reference: main`. 9 tests fail across:
- `tests/unit/sandbox.test.ts` (4 tests)
- `tests/integration/multi-agent-dag.test.ts` (4 tests)
- `tests/integration/spawn-gemini.test.ts` (1 test)

Production usage works (always against a checked-out branch). CI breaks.

### M.21 — `chanakya replay <bogus-uuid>` exit code regression

`tests/cli/replay.test.ts:30` asserts that running `chanakya replay <random-uuid>` for a run that doesn't exist returns exit code 0 (graceful no-op). The CLI currently returns exit code 4. Either the test expectation or the CLI handler is wrong; investigate `src/cli/commands/replay.ts` and fix whichever side is incorrect.

## Fix M.20

In `src/runtime/sandbox.ts:19` (and the `Sandbox.create` constructor / static factory):

1. Resolve the actual base ref before passing to `git worktree add`. Order of preference:
   - If `process.env.CHANAKYA_SANDBOX_BASE_REF` is set, use that.
   - Else, try `git rev-parse --verify <baseBranch>` — if it succeeds, use `baseBranch`.
   - Else, fall back to `git symbolic-ref refs/remotes/origin/HEAD --short` (yields `origin/main`) and strip the `origin/` prefix; verify with `git rev-parse`.
   - Else, fall back to `HEAD` (current commit) — always safe, may detach the worktree but the worker can still create its own branch.

2. Or simpler: pass `HEAD` as the base instead of `main` when running in CI / detached state. The worker's `git checkout -b feat/...` then branches off whatever HEAD is, which is what GitHub Actions checked out.

3. Add a defensive log line when the fallback fires so future debugging is easier.

## Fix M.21

Read `src/cli/commands/replay.ts` and `tests/cli/replay.test.ts:30` to understand the contract:

1. If the test's expectation (exit 0 for missing run) is the correct contract → fix the CLI handler to log a friendly "run not found" + `process.exit(0)`.
2. If exit 4 is the correct contract (treat unknown-run as a programmer error) → update the test's expectation.

Pick whichever is consistent with other CLI commands in the same file (`src/cli/commands/`) — most chanakya CLIs use exit 0 for "nothing to do" cases, exit 1 for errors. Check `status.ts` and `usage.ts` for prior art.

## Tests

- M.20: existing 9 tests should pass. Add a new test that explicitly simulates detached-HEAD by deleting the local `main` ref temporarily (or using a temp git repo with no `main`).
- M.21: keep `tests/cli/replay.test.ts:30` aligned with whatever exit code is chosen.

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `src/runtime/sandbox.ts`, `src/cli/commands/replay.ts`, `tests/unit/sandbox.test.ts` (only if the new test goes there), `tests/cli/replay.test.ts` (only if the expectation needs updating).
- Backward-compat: existing local-dev usage (where `main` exists) must continue to work.
- Run `npm run build && npm test` before push. Now that CI fail-loud is on, the suite must show 686+ pass / 0 fail.

## Git steps

1. `git checkout -b fix/p39-m20m21-ci-detached-head-replay`
2. Implement + test
3. `git add` only in-scope files
4. `git commit -m "fix(p39-m20m21): sandbox fallback base ref + replay exit code"`
5. `git push -u origin fix/p39-m20m21-ci-detached-head-replay`
6. `gh pr create --title "fix(p39-m20m21): CI detached-HEAD sandbox + replay exit" --body "<task summary>"` — title MUST use dashes (lint regex)
7. Call `task_complete(<PR URL>)`

If anything blocks (test failure you can't safely fix, missing context), call `task_failed("<one-line reason>")` instead. Do NOT edit out-of-scope files.
