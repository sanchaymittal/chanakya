# Fix M.12 + M.13 + M.14 — Cascade-fix regression bundle (CRITICAL)

## Problem

PR #255 ("fix(p39-m1m2m3): cascade overhaul") introduced 3 coupled bugs that surfaced live on the very first B-task dispatch (B.6 / centralize-defaults). The implicit-complete code path is exactly what's being abused.

Failure chain (observed 2026-05-01 on B.6 → garbage PR #257):
1. claude-code worker started, read several files including `tests/unit/coordinator-cascade.test.ts` (which contains placeholder `https://github.com/org/repo/pull/42` in its OWN test fixtures).
2. Worker did NOT call `task_complete` (rate limit / prompt-too-long / generic exit).
3. M.1 implicit-detect path fired in `src/runtime/harness.ts` `_detectImplicitComplete`. The PR-URL regex matched the placeholder URL inside the test fixture (because stdout contains all `read_file` outputs).
4. M.1 returned `source: 'implicit'` with summary `[implicit complete] PR: https://github.com/org/repo/pull/42` — a real-looking but FOREIGN repo URL.
5. `src/core/dispatch-one-task.ts:178-187` then ran:
   - `commitAll --allow-empty` → **committed EVERYTHING in worktree, including `CLAUDE.md +2/-125` and 5 OOS test files**
   - `push` → pushed to `chanakya/<runId>/<taskId>` UUID auto-branch (NOT the brief's intended `chore/p39-b6-agent-defaults`)
   - `createPR` → opened PR #257 with title `chanakya: root` and the unreadable UUID branch

PR #257 was closed manually. B.6 reverted. Until this bundle lands, EVERY chanakya dispatch where the worker exits without `task_complete` produces a similar destructive garbage PR.

## Fix (single bundled PR, all 3 sub-fixes)

### M.12 — implicit-complete must require local commits AND scope PR-URL to current repo

In `src/runtime/harness.ts` (around the `_detectImplicitComplete` method introduced in PR #255):

1. **Scope the regex.** Compute the current-repo URL prefix once at construction time:

   ```ts
   import { execFileSync } from 'node:child_process'
   // inside Harness or a small helper
   function currentRepoUrlPrefix(repoRoot: string): string | null {
     try {
       const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot, encoding: 'utf8' }).trim()
       // accept ssh + https forms; normalize to https://github.com/<owner>/<repo>/pull/
       const m = remote.match(/github\.com[:/]+([^/]+)\/([^/.]+)/)
       if (!m) return null
       return `https://github.com/${m[1]}/${m[2]}/pull/`
     } catch { return null }
   }
   ```

   The PR-URL regex must MATCH that prefix only — not arbitrary `github.com/<any>/<any>/pull/`. Foreign-org URLs in stdout are ignored.

2. **AND-gate, not OR-gate.** `_detectImplicitComplete` must require BOTH:
   - A current-repo PR URL in stdout, OR a feature-branch with commits beyond base AND a real `gh pr` for that branch (whichever proves a PR exists)
   - AND `hasCommitsBeyondBase()` returns true (worker actually wrote code)

   If either condition fails → return null (don't fire implicit-complete; fall through to normal failure).

3. Update the corresponding tests in `tests/unit/coordinator-cascade.test.ts` to cover:
   - Foreign-repo URL in stdout + commits = NO implicit-complete (regression test for B.6 disaster).
   - Current-repo URL in stdout + commits = implicit-complete fires.
   - Current-repo URL in stdout + NO commits = NO implicit-complete (worker just printed, didn't write code).
   - No URL but commits + pushed branch = could fire (existing path).

### M.13 — createPR must use the worker's intended branch, not the auto-UUID branch

In `src/core/dispatch-one-task.ts` (around lines 178-187 where the post-implicit createPR happens):

1. Before pushing, detect the active branch in the worker's worktree:

   ```ts
   const branch = execFileSync('git', ['branch', '--show-current'], { cwd: sandbox.root, encoding: 'utf8' }).trim()
   ```

2. If the worker created a sensible feature branch (matches `^(feat|fix|chore|test|docs|refactor)/`), push and `gh pr create` against THAT branch — not the chanakya UUID branch.

3. If the worker is still on the chanakya UUID branch (never `git checkout -b`'d), the implicit-complete path should NOT fire (per M.12 — no commits beyond base on the auto-branch means worker did nothing).

4. Update `Sandbox.createPR` to accept an explicit `branch` parameter (default = current branch detection above). Backward-compat: existing callers pass nothing → behavior unchanged.

5. Update tests + add coverage for "worker checked out feature branch → PR uses feature branch name" and "worker still on UUID branch → no PR".

### M.14 — commit-allowlist instead of commitAll

In `src/runtime/sandbox.ts` (the `commitAll` method or its callers in dispatch-one-task.ts:178):

1. Add a new method `commitAllowlisted(paths: string[], message: string)`:

   ```ts
   commitAllowlisted(paths: string[], message: string): void {
     // refuse to add anything outside the allowlist
     const status = execFileSync('git', ['status', '--porcelain'], { cwd: this.root, encoding: 'utf8' })
     const dirty = status.split('\n').filter(Boolean).map(l => l.slice(3))
     const oos = dirty.filter(p => !paths.some(allow => p === allow || p.startsWith(allow + '/')))
     if (oos.length > 0) {
       throw new Error(`commitAllowlisted: out-of-scope dirty files: ${oos.join(', ')}`)
     }
     execFileSync('git', ['add', ...paths], { cwd: this.root })
     execFileSync('git', ['commit', '-m', message], { cwd: this.root })
   }
   ```

2. The implicit-complete salvage path in `dispatch-one-task.ts` must call `commitAllowlisted` with the brief's "Files in scope" list. Where does the allowlist come from?
   - Parse the brief at `docs/tasks/<runId-or-task-name>.md` for a `## Constraints` block listing scoped paths, OR
   - Extract from a structured `WorkOutput.scope` field if the orchestrator passed one, OR
   - **Simplest**: skip implicit-complete commit-all entirely when there's no allowlist — just emit `task_failed("implicit detect found URL but no commits beyond base AND no allowlist — refusing to commit-all")`.

   Pick the simplest path that prevents the CLAUDE.md-destruction failure mode. Document the choice.

3. The existing `commitAll` method stays (other paths still need it) but is no longer called from the implicit-complete salvage flow.

## Tests

In `tests/unit/coordinator-cascade.test.ts` (extend the existing 11 tests with these 5 regression cases):

1. **M.12 foreign-URL false-positive**: Simulate `_detectImplicitComplete` against stdout containing only `https://github.com/org/repo/pull/42`. Assert returns null (no implicit-complete).
2. **M.12 current-URL true-positive**: Simulate stdout with the actual repo's pull URL + worktree with commits. Assert returns the URL.
3. **M.12 URL without commits**: Simulate stdout with current-repo URL but worktree with no commits beyond base. Assert returns null.
4. **M.13 wrong-branch protection**: Simulate worker still on UUID branch with no checkout. Assert createPR is NOT called (implicit-complete blocked by M.12's no-commits gate).
5. **M.14 OOS commit refused**: Simulate worktree with both in-scope edits and OOS edits. Assert `commitAllowlisted` throws and dispatch-one-task does NOT push.

Existing 11 tests must still pass.

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `src/runtime/harness.ts`, `src/core/dispatch-one-task.ts`, `src/runtime/sandbox.ts`, `tests/unit/coordinator-cascade.test.ts`.
- Do not touch any other test file. Do not modify CLAUDE.md, AGENTS.md, GEMINI.md, README.md, package.json, or workflow files.
- Backward-compat: `Harness.run`, `Sandbox.createPR`, `Sandbox.commitAll` public APIs stay backward-compatible. Add new params as trailing optionals.
- Run `npm run build && npm test` before push. All tests must pass (679+ existing).
- If a pre-existing test fails because of these changes, INVESTIGATE — do not silently edit it. Report blockers via task_failed instead of editing out-of-scope tests.

## Git steps

1. `git checkout -b fix/p39-m12m13m14-cascade-regression`
2. Implement + tests
3. `git add` ONLY the in-scope files
4. `git commit -m "fix(p39-m12m13m14): scope implicit-complete + branch detection + commit allowlist"`
5. `git push -u origin fix/p39-m12m13m14-cascade-regression`
6. `gh pr create --title "fix(p39-m12m13m14): cascade-regression triple fix" --body "<task summary + B.6 disaster + test evidence>"` — title MUST use dashes (lint regex)
7. Call `task_complete(<PR URL>)` — even if PR was created earlier in the run

If anything blocks (test failure you can't safely fix, missing context, ambiguous existing behavior), call `task_failed("<one-line reason>")` instead. Do NOT edit out-of-scope files to make tests green.

**You are running in an isolated git worktree via Agent tool — your edits do not affect the host repo until your branch is merged. Main is currently at the post-#256-close commit; pull main into your worktree if you need it.**
