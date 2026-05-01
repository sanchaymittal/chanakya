# Fix M.16 — Add positive M.13 integration test

## Problem

Reviewer-flagged on PR #259 (minor — test gap). The dispatch-layer wiring `detectWorkerBranch(sandbox.root) ?? undefined` → `createPR(title, body, workerBranch)` is not directly asserted. The single test in M.13 describe block (around `tests/unit/coordinator-cascade.test.ts:635`) is a NEGATIVE case (UUID branch refusal). Need a POSITIVE case that exercises `detectWorkerBranch` with a real conventional branch and asserts `createPR` receives that branch as the 3rd arg.

## Fix

In `tests/unit/coordinator-cascade.test.ts`, add a new test in the M.13 describe block:

```ts
it('passes worker branch to createPR when worker checked out feat/foo', async () => {
  // Setup: harness returns task_complete:source=implicit success
  // sandbox is clean (no dirty files), worker is on `feat/foo` branch
  // detectWorkerBranch should return 'feat/foo'

  const sb = makeSandbox({
    branch: 'chanakya/run-x/task-y',  // the auto-branch (irrelevant)
    currentBranch: 'feat/foo',          // what worker actually checked out
    hasCommitsBeyondBase: true,
    hasUncommittedChanges: false,
  })
  // NOTE: use a non-resolvable placeholder URL to avoid tripping M.1 implicit-detect
  // when this brief is itself read by a worker (M.30 false-positive guard).
  const createPRMock = vi.spyOn(sb, 'createPR').mockResolvedValue('https://github.com/EXAMPLE-ORG/EXAMPLE-REPO/pull/N')

  const session = makeSession({ implicitComplete: true })
  // ... drive dispatchOneTask through the success path ...

  // Assert createPR was called with feat/foo as the 3rd arg (branch override)
  expect(createPRMock).toHaveBeenCalledTimes(1)
  expect(createPRMock).toHaveBeenCalledWith(
    expect.any(String),  // title
    expect.any(String),  // body
    'feat/foo'           // branch — the M.13 wiring
  )
})
```

Also add a coverage test for `detectWorkerBranch` directly (export it from dispatch-one-task.ts if not already) to verify each conventional prefix maps correctly.

## Constraints

- Files in scope: `tests/unit/coordinator-cascade.test.ts`. May export `detectWorkerBranch` from `src/core/dispatch-one-task.ts` if needed (1-line export change is allowed).
- Build clean. Existing tests pass.

## Git steps

1. `git checkout -b test/p39-m16-positive-m13-integration`
2. Implement
3. `git add` in-scope files
4. `git commit -m "test(p39-m16): add positive M.13 detectWorkerBranch → createPR integration test"`
5. `git push -u origin test/p39-m16-positive-m13-integration`
6. `gh pr create --title "test(p39-m16): positive M.13 integration test" --body "<short>"` (DASHES)
7. `task_complete(<PR URL>)`
