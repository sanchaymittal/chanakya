# chanakya Legacy Decommission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the legacy `chanakya run` orchestrator entirely from `main`, restructure the repo to npm workspaces with `packages/daemon` (product), `packages/notify` (helper), and `packages/chanakya` (umbrella shim), and rename internal package scopes from `@cnk/*` → `@sanchaymittal/*`.

**Architecture:** Two sequential PRs against `main`. PR1 is a mechanical refactor: delete archived/legacy directories, move active packages under `packages/`, declare npm workspaces at the root. PR2 is content: add the chanakya umbrella package, rename internal scopes, rewrite agent-contract docs, reset the CHANGELOG. No npm publish, no git tag — packages stay `private: true` with placeholder versions until a future release decision.

**Tech Stack:** Node.js ≥ 20, npm workspaces, TypeScript, vitest. The cnk package uses a UDS-RPC daemon + thin CLI + MCP shim — no changes to that surface.

**Spec:** `docs/superpowers/specs/2026-05-09-chanakya-legacy-decom-design.md` (commit `ca38192`).

---

## Pre-flight (one-time, before Phase 1)

### Task 0: Push prior commits + verify clean baseline

**Files:** none modified.

- [ ] **Step 0.1: Confirm local commits ahead of origin**

```bash
git log --oneline origin/main..HEAD
```

Expected output (3 commits in this order, newest first):
```
ca38192 docs: drop publish ceremony from decom spec — npm unpublished
01b73bf docs: spec for legacy chanakya decommission + workspace restructure
865778b docs: reframe root README as agentic-OS w/ cnk current offering; cnk README daemon-first
```

If the output is different, stop and reconcile before proceeding. The decom branch must start from a main that already has the new READMEs and this spec.

- [ ] **Step 0.2: Push to origin/main**

```bash
git push origin main
```

Expected: `865778b..ca38192  main -> main` push success.

- [ ] **Step 0.3: Verify npm registry state (sanity check)**

```bash
npm view @sanchaymittal/chanakya 2>&1 | grep -E "404|version" | head -2
npm view @cnk/relay 2>&1 | grep -E "404|version" | head -2
npm view @cnk/notify 2>&1 | grep -E "404|version" | head -2
```

Expected: each command prints a 404 line. Any other output (e.g., a `version:` field) means a publish slipped in — stop and ask. The plan assumes nothing is published.

- [ ] **Step 0.4: Capture baseline test counts**

```bash
cd cnk && npm test 2>&1 | tail -5 && cd ..
cd tools/notify && npm test 2>&1 | tail -5 && cd ../..
```

Expected output endings:
- `cnk`: `Test Files  ...  passed`, with the count near `423 passed | 10 skipped`
- `tools/notify`: `Test Files  1 passed`, near `3 passed`

Record the exact pass counts — these are the parity bar for Step 13.5 below.

---

## Phase 1 — PR1: Mechanical decommission + workspace skeleton

Branch: `chore/legacy-decom-pr1`. Single PR. Diff dominated by deletions; logic delta is the root `package.json` rewrite.

### Task 1: Branch from main

**Files:** none modified.

- [ ] **Step 1.1: Create + checkout branch**

```bash
git checkout -b chore/legacy-decom-pr1
```

Expected: `Switched to a new branch 'chore/legacy-decom-pr1'`.

- [ ] **Step 1.2: Confirm clean working tree**

```bash
git status --short
```

Expected: empty output (no modifications, no untracked legacy crud). If untracked files appear, do NOT add them — they'll likely be deleted by later tasks anyway.

### Task 2: Delete `old/` (archived legacy src)

**Files:**
- Delete: `old/` (recursive — 12 dirs, ~1MB)

- [ ] **Step 2.1: Verify the archive is what we think it is**

```bash
ls old/
```

Expected: `agents  artifacts  bench  cli  coordinator  core  memory  observability  runtime  tools  types  util`

- [ ] **Step 2.2: Delete + commit**

```bash
git rm -r old/
git commit -m "chore: remove archived legacy chanakya src (was old/)"
```

Expected `git rm` output: many `rm 'old/<path>'` lines. Commit creates a single deletion-only commit. Reachable via `git log --all`.

### Task 3: Delete root `tests/`

**Files:**
- Delete: `tests/` (131 .ts files)

- [ ] **Step 3.1: Confirm content is legacy-only**

```bash
ls tests/
```

Expected: `agents  bench  ci  cli  coordinator  fixtures  integration  observability  runtime  unit` — all directories that mirror the legacy `old/` structure.

- [ ] **Step 3.2: Delete + commit**

```bash
git rm -r tests/
git commit -m "chore: remove legacy root tests/ (testing the archived old/ tree)"
```

Each cnk and notify package has its own `tests/` under its package — those are NOT touched.

### Task 4: Delete harness wiring directories

**Files:**
- Delete: `.claude-plugin/` (plugin.json + INSTALL.md)
- Delete: `.codex/` (INSTALL.md only)
- Delete: `.opencode/` (INSTALL.md + package.json + node_modules)
- Delete: `.ag/` (INSTALL.md only)

These wired the legacy `chanakya serve --stdio` orchestrator into agent harnesses. cnk's MCP shim is documented in `cnk/README.md`; users self-wire.

- [ ] **Step 4.1: Delete tracked harness dirs**

```bash
git rm -r .claude-plugin/ .codex/ .opencode/ .ag/
```

Expected: `rm '<dir>/<file>'` lines for each.

- [ ] **Step 4.2: Remove untracked .opencode artifacts if any**

```bash
rm -rf .opencode 2>/dev/null || true
```

`.opencode/` contains `node_modules/` from `npm install` runs that may not be tracked. After `git rm` it could leave the dir partially populated.

- [ ] **Step 4.3: Commit**

```bash
git commit -m "chore: remove legacy harness wirings (.claude-plugin, .codex, .opencode, .ag)"
```

### Task 5: Delete legacy `docs/` files

**Files:**
- Delete: `docs/architecture.md`
- Delete: `docs/cli.md`
- Delete: `docs/harness.md`
- Delete: `docs/observability.md`
- Delete: `docs/mcp-server.md`
- Delete: `docs/adding-an-agent.md`
- Delete: `docs/tooling.md`
- Delete: `docs/events.md`
- Delete: `docs/deerflow-features.md`
- Delete: `docs/p40-sqlite-removal-scope.md`
- Delete: `docs/p41-cli-wrap-analysis.md`
- Delete: `docs/race28-fix-list.md`
- Delete: `docs/p41-arch/` (full directory)
- Delete: `docs/tasks/` (full directory)
- Delete: `docs/audits/` (full directory)
- Delete: pre-cnk specs under `docs/superpowers/specs/` — see Step 5.2

**Kept** (verify in Step 5.3):
- `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md`
- `docs/superpowers/specs/2026-05-08-cnk-mcp-to-daemon-migration-design.md`
- `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md`
- `docs/superpowers/specs/2026-05-09-chanakya-legacy-decom-design.md` (this spec)
- `docs/cnk-fix-list-2026-05-08.md`
- `docs/end-to-end/` (only if cnk-related; verify in Step 5.3)
- `docs/superpowers/plans/2026-05-08-cnk-*` and `2026-05-09-chanakya-legacy-decom.md` (this plan)

- [ ] **Step 5.1: Delete the obvious legacy files + directories**

```bash
git rm docs/architecture.md docs/cli.md docs/harness.md docs/observability.md \
       docs/mcp-server.md docs/adding-an-agent.md docs/tooling.md docs/events.md \
       docs/deerflow-features.md docs/p40-sqlite-removal-scope.md \
       docs/p41-cli-wrap-analysis.md docs/race28-fix-list.md
git rm -r docs/p41-arch/ docs/tasks/ docs/audits/
```

- [ ] **Step 5.2: Delete pre-cnk specs**

```bash
ls docs/superpowers/specs/
```

Expected list includes 2026-04-* and earlier 2026-05-* files describing the legacy orchestrator. Delete everything matching:
```bash
git rm docs/superpowers/specs/2026-04-*.md
git rm docs/superpowers/specs/2026-05-05-chanakya-mcp-agent-surface-design.md
```

Expected kept files in that dir after Step 5.2:
- `2026-05-08-cnk-event-protocol-design.md`
- `2026-05-08-cnk-mcp-to-daemon-migration-design.md`
- `2026-05-08-gemini-adapter-sdk-migration-design.md`
- `2026-05-09-chanakya-legacy-decom-design.md`

Verify:
```bash
ls docs/superpowers/specs/
# expect exactly the 4 files above
```

- [ ] **Step 5.3: Inspect + decide on `docs/end-to-end/`**

```bash
ls docs/end-to-end/ 2>/dev/null && head -20 docs/end-to-end/*.md 2>/dev/null
```

If contents reference `chanakya run`, scorers, worktrees, or other legacy concepts: `git rm -r docs/end-to-end/`.
If contents reference cnk dispatch / daemon / notify: keep.
If unclear: keep, flag in PR description for reviewer decision.

- [ ] **Step 5.4: Inspect + decide on pre-cnk plans**

```bash
ls docs/superpowers/plans/
```

Keep only:
- `2026-05-08-cnk-event-protocol-mvp.md`
- `2026-05-08-cnk-event-protocol-mvp.followups.md`
- `2026-05-08-cnk-mcp-to-daemon-migration.md`
- `2026-05-08-gemini-adapter-harvest.md`
- `2026-05-09-chanakya-legacy-decom.md` (this plan)

Delete the rest:
```bash
git rm docs/superpowers/plans/2026-05-05-chanakya-mcp-agent-surface.md
```

- [ ] **Step 5.5: Commit**

```bash
git commit -m "chore: remove legacy docs (orchestrator architecture, scorers, harness, p41-arch, tasks, audits)"
```

### Task 6: Delete root build/test config that targets legacy

**Files:**
- Delete: `tsconfig.json` (broken — `rootDir: "src"` but `src/` is gone)
- Delete: `vitest.config.ts` (root-level vitest pointed at deleted `tests/`)

- [ ] **Step 6.1: Delete + commit**

```bash
git rm tsconfig.json vitest.config.ts
git commit -m "chore: remove broken root tsconfig.json + vitest.config.ts (targeted deleted src/ + tests/)"
```

Each surviving package (`cnk`, `tools/notify`) owns its own `tsconfig.json` + `vitest.config.ts` — those stay untouched.

### Task 7: Delete legacy supporting files at root

**Files:**
- Delete: `entities.json` (legacy graph entities)
- Delete: `mempalace.yaml` (legacy mempalace wing config)
- Delete: `task.md` (audit-follow-up tracker, 2026-05-01 era)
- Delete: `LICENSE-codeburn.md` (extra license file from a vendored dependency that was archived to old/)
- Delete: `config/` directory (`config/default-registry.json` — empty agent registry for legacy scorer)
- Delete: `hooks/` directory (`hooks/hooks.json` — references deleted `graphify-out/`)
- Delete: `scripts/` directory (`check-harness-worktree.sh`, `setup-harness-worktree.sh`, `test-check-harness-worktree.sh` — supported the legacy harness convention from CLAUDE.md)
- Delete: `ops/` directory (`ops/phoenix/` — legacy observability docker compose)
- Delete: `graphify-out/` directory (legacy graph dump; can be regenerated post-restructure via `/graphify` if needed)

- [ ] **Step 7.1: Verify each is legacy before deleting**

```bash
head -5 entities.json mempalace.yaml task.md config/default-registry.json hooks/hooks.json
ls scripts/ ops/
test -d graphify-out && echo "graphify-out exists" || echo "absent"
test -f LICENSE-codeburn.md && head -3 LICENSE-codeburn.md
ls skills/
```

Each output should match what was already inspected during the brainstorm (legacy content). If `LICENSE-codeburn.md` is empty or missing, skip it.

`skills/` should contain ONLY: `cavecrew/`, `caveman/`, `caveman-commit/`, `caveman-compress/`, `caveman-help/`, `caveman-review/`, `caveman-stats/`, `compress/`. If any of `chanakya/`, `chanakya-usage/`, or `spawn-agent.md` appear, those are legacy — add them to the deletion list in Step 7.2.

- [ ] **Step 7.2: Delete + commit**

```bash
git rm entities.json mempalace.yaml task.md
git rm -f LICENSE-codeburn.md 2>/dev/null || true
git rm -r config/ hooks/ scripts/ ops/
git rm -r graphify-out/ 2>/dev/null || true   # may not be tracked
rm -rf graphify-out/ 2>/dev/null || true       # cleanup untracked
git commit -m "chore: remove legacy root supporting files (entities, mempalace.yaml, task.md, config/, hooks/, scripts/, ops/, graphify-out/)"
```

### Task 8: Delete `CLAUDE.md` and `GEMINI.md`

**Files:**
- Delete: `CLAUDE.md` (project-level legacy contract)
- Delete: `GEMINI.md`

`AGENTS.md` is the single contract going forward (rewritten in PR2).

- [ ] **Step 8.1: Delete + commit**

```bash
git rm CLAUDE.md GEMINI.md
git commit -m "chore: remove per-agent contract files (CLAUDE.md, GEMINI.md) — AGENTS.md is the single source"
```

### Task 9: Move `cnk/` → `packages/daemon/`

**Files:**
- Move: every file under `cnk/` → `packages/daemon/`

- [ ] **Step 9.1: Ensure `packages/` doesn't exist yet**

```bash
test -d packages && echo "EXISTS — STOP" || echo "absent — ok"
```

Expected: `absent — ok`. If it exists, investigate before continuing — should be a clean repo at this point.

- [ ] **Step 9.2: Create packages/ + move cnk/**

```bash
mkdir -p packages
git mv cnk packages/daemon
```

Expected: `git mv` succeeds silently. The cnk package is `git mv`-able as a unit because it has no incoming relative imports from outside (verified separately in Task 11).

- [ ] **Step 9.3: Remove cnk/node_modules + dist if present (will reinstall under workspace)**

```bash
rm -rf packages/daemon/node_modules packages/daemon/dist
```

Workspace install in Task 13 regenerates these.

- [ ] **Step 9.4: Commit**

```bash
git commit -m "chore: git mv cnk → packages/daemon"
```

### Task 10: Move `tools/notify/` → `packages/notify/`

**Files:**
- Move: every file under `tools/notify/` → `packages/notify/`
- Delete: `tools/` (now empty)

- [ ] **Step 10.1: Move**

```bash
git mv tools/notify packages/notify
```

- [ ] **Step 10.2: Remove notify build artifacts**

```bash
rm -rf packages/notify/node_modules packages/notify/dist
```

- [ ] **Step 10.3: Remove now-empty `tools/`**

```bash
test -z "$(ls tools/ 2>/dev/null)" && rmdir tools/ && echo "removed empty tools/" || echo "tools/ NOT empty — investigate: $(ls tools/)"
```

Expected: `removed empty tools/`. If `tools/` has other content, fail — Task scope is wrong; reconcile before continuing.

- [ ] **Step 10.4: Commit**

```bash
git commit -m "chore: git mv tools/notify → packages/notify; remove empty tools/"
```

### Task 11: Verify no cross-package relative imports

This is a gate — if it fails, the `git mv`s broke something.

- [ ] **Step 11.1: Grep for relative imports crossing package boundaries**

```bash
grep -rn "from '\\.\\./" packages/daemon/src packages/notify/src 2>/dev/null \
  | grep -E "(cnk|notify)/"
```

Expected: empty output (no cross-package relative imports). If any line prints, that import was relying on the old `cnk/` or `tools/notify/` paths and needs to be rewritten as a workspace package import (e.g., `from '@cnk/notify'`).

If lines print, fix each one inline: replace the relative path with the workspace package name. After fixing, re-run the grep until empty. Then:

```bash
git add packages/
git commit -m "fix: rewrite cross-package relative imports as workspace package imports"
```

If empty on first run, no commit needed — proceed.

### Task 12: Write workspace root `package.json`

**Files:**
- Modify: `package.json` (full rewrite)

- [ ] **Step 12.1: Replace root `package.json` content**

Write this exact content:

```json
{
  "name": "chanakya-monorepo",
  "private": true,
  "version": "0.0.0",
  "description": "Agentic OS for coding agents — workspace root.",
  "license": "ISC",
  "repository": "github:sanchaymittal/chanakya",
  "workspaces": [
    "packages/*"
  ],
  "scripts": {
    "build": "npm run -ws --if-present build",
    "test": "npm run -ws --if-present test",
    "lint": "npm run -ws --if-present lint"
  }
}
```

Notes:
- `private: true` — root never publishes accidentally.
- No `bin`, no `main`, no legacy `files`, no `dependencies` block.
- `name: chanakya-monorepo` is internal-only (private package); not on npm.
- `workspaces: ["packages/*"]` lets npm symlink-install cnk + notify.

- [ ] **Step 12.2: Delete root `package-lock.json` (will regenerate)**

```bash
rm package-lock.json
```

- [ ] **Step 12.3: Commit**

```bash
git add package.json
git rm package-lock.json
git commit -m "chore: workspace root package.json (private, declares packages/*)"
```

### Task 13: Verify workspace install + build + test green

This is the PR1 acceptance gate. All four sub-steps must pass before PR1 is reviewable.

- [ ] **Step 13.1: Workspace install**

```bash
npm install
```

Expected:
- npm symlinks `packages/daemon` + `packages/notify` into root `node_modules/`.
- New `package-lock.json` written at root.
- Each package's transitive deps resolved.
- No errors. Warnings about missing optional deps are fine.

- [ ] **Step 13.2: Workspace build**

```bash
npm run build
```

Expected:
- `npm run -ws --if-present build` runs cnk's build then notify's build.
- Each package tsc-compiles to its own `dist/`.
- No errors.

- [ ] **Step 13.3: Workspace test**

```bash
npm test
```

Expected counts (must match the baseline from Step 0.4):
- cnk: ~423 passed, 10 skipped (or whatever Step 0.4 captured)
- notify: 3 passed

- [ ] **Step 13.4: Commit the regenerated lockfile**

```bash
git add package-lock.json
git commit -m "chore: regenerate root package-lock under workspaces"
```

- [ ] **Step 13.5: Deletion grep gate**

```bash
git ls-tree -r HEAD --name-only | grep -E "^(old/|tests/|\\.claude-plugin/|\\.codex/|\\.opencode/|\\.ag/|GEMINI\\.md|CLAUDE\\.md|tsconfig\\.json|vitest\\.config\\.ts|entities\\.json|mempalace\\.yaml|task\\.md|config/|hooks/|scripts/|ops/|graphify-out/|tools/|cnk/)"
```

Expected: empty output. Any match means a legacy path slipped through. Reconcile before opening the PR.

### Task 14: Update root `README.md` paths

**Files:**
- Modify: `README.md` (path references only)

The README was rewritten in commit `865778b` to frame chanakya as agentic-OS / cnk as offering. Now it needs three small path updates: `cnk/` → `packages/daemon/`.

- [ ] **Step 14.1: Find references**

```bash
grep -n "cnk/\|tools/notify\|\\./cnk\\|cnk/README\\.md" README.md
```

- [ ] **Step 14.2: Edit the matches**

Update each match in `README.md`:
- `cd cnk` → `cd packages/daemon`
- `[`cnk/README.md`](./cnk/README.md)` → `[`packages/daemon/README.md`](./packages/daemon/README.md)` (multiple occurrences)
- Repo layout block — change `cnk/` → `packages/daemon/`, `tools/` line removed (folded into `packages/`).

After edits, the layout block in the "Repo layout" section should read:

```
packages/
  cnk/        — current product: daemon + CLI + MCP shim + adapters
  notify/     — kind=exec subscriber transport helper (cnk-notify CLI)
docs/         — cnk-related specs + design docs
skills/       — agent behavior contracts (general utilities)
```

- [ ] **Step 14.3: Commit**

```bash
git add README.md
git commit -m "docs: update README path references to packages/daemon + packages/notify"
```

### Task 15: Final PR1 verification + open PR

- [ ] **Step 15.1: Smoke build + test one more time**

```bash
npm run build && npm test
```

Both must complete green.

- [ ] **Step 15.2: Push branch**

```bash
git push -u origin chore/legacy-decom-pr1
```

- [ ] **Step 15.3: Open PR**

```bash
gh pr create --base main --title "chore: decommission legacy chanakya, restructure to workspaces" --body "$(cat <<'EOF'
## Summary

Mechanical decom + workspace skeleton, per spec
`docs/superpowers/specs/2026-05-09-chanakya-legacy-decom-design.md`.

- Delete archived legacy `old/` (was `src/` pre-`1257ff4`)
- Delete root `tests/`, harness wirings (`.claude-plugin`, `.codex`, `.opencode`, `.ag`)
- Delete legacy `docs/` (architecture, cli, harness, observability, mcp-server, adding-an-agent, tooling, events, deerflow-features, p40-sqlite-removal-scope, p41-cli-wrap-analysis, race28-fix-list, p41-arch/, tasks/, audits/, pre-cnk specs)
- Delete legacy root supporting files (`entities.json`, `mempalace.yaml`, `task.md`, `config/`, `hooks/`, `scripts/`, `ops/`, `graphify-out/`, `LICENSE-codeburn.md`)
- Delete root `tsconfig.json` + `vitest.config.ts` (targeted deleted `src/` and `tests/`)
- Delete `CLAUDE.md` + `GEMINI.md` (single contract = `AGENTS.md`, rewritten in PR2)
- `git mv cnk packages/daemon` + `git mv tools/notify packages/notify`; remove empty `tools/`
- Root `package.json` rewritten as private workspace shell (`workspaces: ["packages/*"]`)
- Regenerate root `package-lock.json` under workspaces

No npm publish, no git tag — packages stay `private: true`. Versions are placeholders.

## Test plan
- [ ] `npm install` resolves cleanly
- [ ] `npm run build` builds both packages
- [ ] `npm test` matches baseline (cnk ~423/10, notify 3)
- [ ] No legacy paths in `git ls-tree -r HEAD`
EOF
)"
```

- [ ] **Step 15.4: Wait for CI / merge**

After CI green and review, merge with `gh pr merge --merge --delete-branch`. Do NOT proceed to Phase 2 until PR1 is on main.

---

## Phase 2 — PR2: Umbrella + scope rename + agent contract reset

Branch: `chore/legacy-decom-pr2`. Opens after PR1 merges.

### Task 16: Branch from updated main

- [ ] **Step 16.1: Sync main + branch**

```bash
git checkout main
git pull origin main
git checkout -b chore/legacy-decom-pr2
```

- [ ] **Step 16.2: Confirm PR1 landed**

```bash
ls packages/
test -f packages/daemon/package.json && echo "ok" || echo "MISSING — STOP"
```

Expected: `cnk  notify` and `ok`.

### Task 17: Create umbrella package skeleton

**Files:**
- Create: `packages/chanakya/package.json`
- Create: `packages/chanakya/index.js`
- Create: `packages/chanakya/README.md`

- [ ] **Step 17.1: Write `packages/chanakya/package.json`**

```bash
mkdir -p packages/chanakya
```

Then write `packages/chanakya/package.json`:

```json
{
  "name": "@sanchaymittal/chanakya",
  "version": "0.0.0",
  "private": true,
  "description": "Agentic OS for coding agents — current product is cnk.",
  "license": "ISC",
  "repository": "github:sanchaymittal/chanakya",
  "keywords": ["agent", "mcp", "cli", "cnk", "orchestration"],
  "main": "index.js",
  "files": ["index.js", "README.md"],
  "dependencies": {
    "@sanchaymittal/cnk": "*"
  }
}
```

- [ ] **Step 17.2: Write `packages/chanakya/index.js`**

```js
module.exports = require('@sanchaymittal/cnk');
```

That's the entire file — one line. The umbrella is a re-export shim; consumers that depend on `@sanchaymittal/chanakya` resolve through to cnk's public surface.

- [ ] **Step 17.3: Write `packages/chanakya/README.md`**

```markdown
# @sanchaymittal/chanakya

Umbrella package for the chanakya agentic OS. The current product is **cnk** —
re-exported from this package. New code should depend on `@sanchaymittal/cnk`
directly. See [`../cnk/README.md`](../cnk/README.md) for the full surface.
```

- [ ] **Step 17.4: Commit**

```bash
git add packages/chanakya/
git commit -m "feat: add @sanchaymittal/chanakya umbrella package (re-exports cnk)"
```

### Task 18: Rename `@cnk/relay` → `@sanchaymittal/cnk`

**Files:**
- Modify: `packages/daemon/package.json` (name + version + private)
- Modify: `packages/daemon/package-lock.json` (name field)

- [ ] **Step 18.1: Edit `packages/daemon/package.json`**

Change the top three fields:

Before:
```json
{
  "name": "@cnk/relay",
  "version": "0.0.1",
  "description": "Cross-provider subagent relay over MCP — MVP",
```

After:
```json
{
  "name": "@sanchaymittal/cnk",
  "version": "0.0.0",
  "private": true,
  "description": "Cross-provider subagent relay — daemon + CLI + MCP shim",
```

Leave all other fields (`type`, `main`, `bin`, `scripts`, `dependencies`, etc.) unchanged.

- [ ] **Step 18.2: Edit `packages/daemon/package-lock.json` name fields**

Two `"name": "@cnk/relay"` lines exist (root + nested at line ~8). Change both to `"name": "@sanchaymittal/cnk"`.

- [ ] **Step 18.3: Verify**

```bash
grep -n '"name":' packages/daemon/package.json packages/daemon/package-lock.json
```

Expected: `@sanchaymittal/cnk` in all three positions; no remaining `@cnk/relay`.

### Task 19: Rename `@cnk/notify` → `@sanchaymittal/cnk-notify`

**Files:**
- Modify: `packages/notify/package.json`
- Modify: `packages/notify/package-lock.json`

- [ ] **Step 19.1: Edit `packages/notify/package.json`**

Before:
```json
{
  "name": "@cnk/notify",
  "version": "0.0.1",
  "private": true,
```

After:
```json
{
  "name": "@sanchaymittal/cnk-notify",
  "version": "0.0.0",
  "private": true,
```

- [ ] **Step 19.2: Edit `packages/notify/package-lock.json` name fields**

Two `"name": "@cnk/notify"` lines (root + nested). Change both to `"name": "@sanchaymittal/cnk-notify"`.

- [ ] **Step 19.3: Verify**

```bash
grep -n '"name":' packages/notify/package.json packages/notify/package-lock.json
```

Expected: `@sanchaymittal/cnk-notify` in all three positions; no remaining `@cnk/notify`.

### Task 20: Sweep + verify no `@cnk/` references remain

This is the gate that catches missed internal imports.

- [ ] **Step 20.1: Grep for any remaining `@cnk/` strings**

```bash
grep -rn "@cnk/" packages/ --include="*.ts" --include="*.js" --include="*.json" --include="*.md" 2>/dev/null | grep -v node_modules | grep -v dist/
```

Expected: empty output.

If any line prints, fix it inline:
- In source: rewrite import path to the new scope (`@cnk/notify` → `@sanchaymittal/cnk-notify`).
- In schemas / fixtures / docs: rewrite the literal string.
- In package-lock.json (regen path): regenerate via Step 21.1.

After fixes, re-run grep until empty.

- [ ] **Step 20.2: Commit rename**

```bash
git add packages/daemon/ packages/notify/
git commit -m "chore: rename @cnk/relay → @sanchaymittal/cnk and @cnk/notify → @sanchaymittal/cnk-notify"
```

### Task 21: Regenerate root lockfile + verify build/test/smoke

- [ ] **Step 21.1: Reinstall to refresh symlinks under new names**

```bash
rm -rf node_modules packages/*/node_modules
npm install
```

Expected: workspace symlinks under `node_modules/@sanchaymittal/cnk`, `node_modules/@sanchaymittal/cnk-notify`, `node_modules/@sanchaymittal/chanakya`. New root `package-lock.json` reflecting renamed packages.

- [ ] **Step 21.2: Build + test**

```bash
npm run build && npm test
```

Both green; counts unchanged from Phase 1 baseline.

- [ ] **Step 21.3: Smoke the umbrella**

```bash
node -e "console.log(Object.keys(require('@sanchaymittal/chanakya')))"
```

Expected: a list of cnk's public exports (whatever cnk's `main` re-exports). Non-empty array.

- [ ] **Step 21.4: Commit lockfile**

```bash
git add package-lock.json
git commit -m "chore: regenerate root lockfile after scope rename"
```

### Task 22: Rewrite `AGENTS.md`

**Files:**
- Modify: `AGENTS.md` (full rewrite)

Read current content first to preserve any still-relevant items (cnk, notify, workspaces conventions).

- [ ] **Step 22.1: Inspect current AGENTS.md**

```bash
wc -l AGENTS.md && head -50 AGENTS.md
```

- [ ] **Step 22.2: Replace AGENTS.md content**

Write this content, replacing the entire file:

```markdown
# AGENTS.md — chanakya agentic OS

This file is the single contract for AI coding agents working in this
repository. It supersedes the deleted `CLAUDE.md` and `GEMINI.md`.

## Repo shape

`chanakya` is an agentic OS for coding agents. The current product is `cnk`
(cross-provider subagent relay). The repo is an npm workspace:

- `packages/daemon/` — daemon + thin CLI + MCP shim + adapters
- `packages/notify/` — `cnk-notify` CLI shim for `kind=exec` subscriber transport
- `packages/chanakya/` — umbrella package re-exporting `@sanchaymittal/cnk`

All three packages are `private: true` with `version: 0.0.0`. Nothing is
published to npm yet.

## Where to add code

- New cnk feature → `packages/daemon/src/...`
- New adapter → `packages/daemon/src/adapters/<name>.ts` + register in
  `packages/daemon/src/adapters/index.ts`
- New CLI subcommand → `packages/daemon/src/cli/<name>.ts` + register in
  `packages/daemon/src/cli.ts`
- New transport for `cnk sub create --kind <kind>` → extend
  `packages/daemon/src/mcp-tools/subscribe.ts` validator + add a delivery path
- Cross-cutting helper used by multiple packages → propose a new package
  under `packages/<name>/` rather than reaching across paths

## Daemon discipline

cnk is daemon-first. The CLI and MCP shim are thin proxies over the same
UDS-RPC daemon. Don't add features to one surface without the other —
behavior parity is enforced.

- Notify-default: register a `NotifyTarget` (`{kind, path|cmd, args?}`) per
  dispatch. Polling via `tail` is for streaming, not terminal-event
  detection.
- Adapters speak provider-native auth via the provider's home dir
  (`~/.claude/`, `~/.codex/`, `~/.gemini/`, etc). cnk holds no API keys.

## Conventions

- Tests live next to source under `packages/<pkg>/tests/`. Vitest. Run with
  `npm test` at repo root (or per-package).
- TDD where the work is logic-bearing. Mechanical changes (renames,
  relocations, doc edits) don't need tests, but require a verification step.
- Commits should be small and descriptive. Use conventional-commits prefixes
  (`feat:`, `fix:`, `chore:`, `docs:`, `test:`).
- Branches: `feat/<short>` for features, `fix/<short>` for bugs,
  `chore/<short>` for refactors and cleanup.
- Open PRs against `main`. Do not push directly to `main`.

## Subagent dispatch (this repo's own dogfood path)

When working on cnk inside an agent harness, you can dispatch sibling
subagents via cnk itself:

```ts
mcp__cnk__dispatch({
  agent: 'claude-code',
  intent: '...',
  notify: [{ kind: 'file', path: '/abs/inbox/done.json' }],
})
```

Or from a shell:
```bash
cnk dispatch --intent '...' --agent claude-code \
  --notify-file /abs/inbox/done.json
```

See `packages/daemon/README.md` for the full surface.

## Adding a new agent

1. Create `packages/daemon/src/adapters/<name>.ts` implementing the adapter
   interface (see existing adapters for the shape).
2. Register in `packages/daemon/src/adapters/index.ts`.
3. Add the agent name to the union in
   `packages/daemon/src/mcp-tools/dispatch.ts` (and anywhere else the adapter
   list is enumerated — search for existing adapter names to find the
   surface).
4. Add tests under `packages/daemon/tests/adapters/<name>.test.ts` covering
   happy path + error path + token usage shape parity with `claude.ts`.
5. Update `packages/daemon/README.md` adapter list.
6. Document any provider-side quirks in the adapter's source comments
   (kept minimal — README captures user-facing notes).

## Things to avoid

- Don't reach into `packages/<other>/src/...` via relative paths. Use the
  workspace package name (`@sanchaymittal/cnk`, `@sanchaymittal/cnk-notify`).
- Don't re-introduce harness-wiring directories (`.claude-plugin/`, `.codex/`,
  `.opencode/`, `.ag/`). Users self-wire per `packages/daemon/README.md`.
- Don't recreate `CLAUDE.md` or `GEMINI.md`. This file is the contract.
- Don't `npm publish` without an explicit decision recorded in a spec.
- Don't add `_underscore`-prefixed fields to RPC inputs without stripping
  them at the trust boundary (see `packages/daemon/src/mcp-tools/dispatch.ts`
  for the pattern).
```

- [ ] **Step 22.3: Commit**

```bash
git add AGENTS.md
git commit -m "docs: rewrite AGENTS.md as single contract for the new repo shape"
```

### Task 23: Reset `CHANGELOG.md`

**Files:**
- Modify: `CHANGELOG.md` (full rewrite)

- [ ] **Step 23.1: Replace CHANGELOG.md content**

```markdown
# Changelog

All notable changes to this project will be documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Removed
- Legacy `chanakya run` orchestrator. Was archived to `old/` in commit
  `1257ff4` (2026-05-06); now deleted entirely from `main`. Reachable via
  `git log --all`.
- Harness wiring directories: `.claude-plugin/`, `.codex/`, `.opencode/`,
  `.ag/`. Users wire their host agent against `cnk serve` directly per
  `packages/daemon/README.md`.
- Per-agent contract files `CLAUDE.md` and `GEMINI.md`. Single contract
  source is `AGENTS.md`.
- Legacy supporting files at the repo root: `entities.json`,
  `mempalace.yaml`, `task.md`, `config/`, `hooks/`, `scripts/`, `ops/`,
  `graphify-out/`.
- Legacy `docs/` content (architecture, cli, harness, observability,
  mcp-server, adding-an-agent, tooling, events, deerflow-features, p40,
  p41, p41-arch/, tasks/, audits/, pre-cnk specs).
- Root `tsconfig.json` + `vitest.config.ts` (targeted deleted `src/` +
  `tests/`).

### Added
- npm-workspaces layout: `packages/daemon/`, `packages/notify/`,
  `packages/chanakya/` (umbrella shim re-exporting cnk). All packages
  `private: true` with placeholder version `0.0.0` until first publish
  decision.
- Root `AGENTS.md` rewritten as single contract for AI coding agents
  working in this repo.

### Changed
- Internal package scope `@cnk/relay` → `@sanchaymittal/cnk` and
  `@cnk/notify` → `@sanchaymittal/cnk-notify`.

### Migration (for any future legacy consumer)
- Replace `chanakya run "intent"` calls with `cnk dispatch --intent ...`.
- Replace `chanakya serve --stdio` MCP wirings with `cnk serve`.
- Replace `chanakya status` / `usage` / `tokens` with `cnk status` /
  `cnk usage --runId`.

The `Unreleased` heading converts to a versioned heading at first publish.
```

- [ ] **Step 23.2: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs: reset CHANGELOG to Unreleased — describe legacy decom + workspace restructure"
```

### Task 24: Final PR2 verification + open PR

- [ ] **Step 24.1: Final smoke**

```bash
npm run build && npm test
node -e "console.log(Object.keys(require('@sanchaymittal/chanakya')))"
grep -rn "@cnk/" packages/ --include="*.ts" --include="*.js" --include="*.json" --include="*.md" 2>/dev/null | grep -v node_modules | grep -v dist/
```

Expected:
- build + test green
- `node -e ...` prints non-empty array
- final grep prints nothing

- [ ] **Step 24.2: Push branch**

```bash
git push -u origin chore/legacy-decom-pr2
```

- [ ] **Step 24.3: Open PR**

```bash
gh pr create --base main --title "chore: chanakya umbrella + @sanchaymittal scope rename + agent contract reset" --body "$(cat <<'EOF'
## Summary

PR2 of the legacy decom (PR1 was the mechanical part). Per spec
`docs/superpowers/specs/2026-05-09-chanakya-legacy-decom-design.md`.

- Add `packages/chanakya/` umbrella package — `@sanchaymittal/chanakya`
  re-exports `@sanchaymittal/cnk` (1-line shim).
- Rename `@cnk/relay` → `@sanchaymittal/cnk` and `@cnk/notify` →
  `@sanchaymittal/cnk-notify`. All three packages stay `private: true`,
  `version: 0.0.0`.
- Rewrite `AGENTS.md` as the single contract for AI coding agents working
  in this repo.
- Reset `CHANGELOG.md` with an `Unreleased` entry covering both PRs.

No npm publish, no git tag — packages remain unpublished. Versions and
release decisions are deferred.

## Test plan
- [ ] `npm install` resolves cleanly with new package names
- [ ] `npm run build` builds all three packages
- [ ] `npm test` matches Phase 1 baseline counts
- [ ] `node -e "require('@sanchaymittal/chanakya')"` resolves through
      umbrella to cnk surface
- [ ] No `@cnk/*` strings remain in `packages/`
EOF
)"
```

- [ ] **Step 24.4: Wait for CI / merge**

After CI green and review, merge with `gh pr merge --merge --delete-branch`. Decom complete.

---

## Post-merge cleanup (optional)

Not part of the PRs. Do these later if useful:

- Regenerate `graphify-out/` via `/graphify` skill if knowledge-graph navigation is wanted.
- Update auto-memory drawers that reference legacy `cnk/src/...` paths to point at `packages/daemon/src/...` (or let them decay naturally).
- When the first real release happens: flip `private: false` on the relevant package(s), assign real versions, write a versioned CHANGELOG heading, `npm publish` ordered (cnk → notify → chanakya).

---

## Self-review notes

- Spec coverage: every numbered step in the spec maps to a task above. PR1 §1-§6 → Tasks 0-15. PR2 §1-§5 → Tasks 16-24.
- Type/name consistency: `@sanchaymittal/cnk` (not `@sanchaymittal/cnk-relay`), `@sanchaymittal/cnk-notify` (not `@sanchaymittal/notify`), `@sanchaymittal/chanakya` (umbrella). Used consistently throughout.
- Placeholders: none. Every step has actual content.
- Open questions from the spec: handled inline (Step 5.3 for `docs/end-to-end/`, Step 7.1 verifies before delete, Step 0.3 sanity-checks npm registry).
