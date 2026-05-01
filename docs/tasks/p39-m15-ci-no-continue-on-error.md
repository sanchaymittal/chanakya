# Fix M.15 — drop `continue-on-error: true` from CI test job (CRITICAL)

## Problem

`.github/workflows/test.yml` (or whichever workflow runs `vitest`) has `continue-on-error: true` on the test step. Result: GitHub marks the test job green even when vitest has real failures. Discovered live on PR #256 — `tests/unit/catalog.test.ts:50` was clearly broken locally but CI showed pass.

This means EVERY recent merge could have shipped hidden regressions. We can't trust the audit's "CI green" verdicts at all until this is fixed.

## Fix

1. Locate the workflow file(s) under `.github/workflows/` that run `npm test` (likely `test.yml` or `ci.yml`).
2. Find the step that runs `npm test` / `npx vitest`. If it has `continue-on-error: true`, REMOVE that line. The test step must fail the job on red tests.
3. If multiple workflows have this pattern, fix all of them.
4. Verify the workflow file is syntactically valid (`yamllint` or just open in editor — wrong indent breaks the workflow silently).

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `.github/workflows/*.yml` (or `*.yaml`).
- Do not modify test files, source files, package.json, or any other non-workflow file.
- This change cannot be tested locally — we trust the YAML edit + push and watch CI on the PR itself.

## Git steps

1. `git checkout -b fix/p39-m15-ci-no-continue-on-error`
2. Edit the workflow file(s)
3. `git add .github/workflows/...` (only those)
4. `git commit -m "fix(p39-m15): drop continue-on-error from CI test step (no more false greens)"`
5. `git push -u origin fix/p39-m15-ci-no-continue-on-error`
6. `gh pr create --title "fix(p39-m15): CI test step no continue-on-error" --body "<short summary explaining the false-green problem>"` — title MUST use dashes (lint regex)
7. Watch the PR's own CI run — if any test job goes RED on this PR, that's a pre-existing regression masked by the bug we're fixing. Note it in the PR body so a follow-up audit can address it.
8. Call `task_complete(<PR URL>)`

## Why this is small but important

This is a 1–2 line YAML change but unlocks honest CI signal. Without it, every reviewer verdict that says "CI green" is suspect. Land this BEFORE any other fix-loop or B-task dispatch.
