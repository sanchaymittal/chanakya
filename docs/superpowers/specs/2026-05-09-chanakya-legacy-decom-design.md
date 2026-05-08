# 2026-05-09 — chanakya legacy decommission design

**Status:** brainstorm-locked, awaiting plan + execution.
**Sequencing:** two PRs (mechanical, then identity+docs).
**Reverts via:** `git tag v0.1.x-legacy` (created in PR1 step 1) — drop/clobber-safe.

---

## Why

cnk has become the product. The legacy `chanakya run` orchestrator under `src/`
was already archived to `old/` at commit `1257ff4` (2026-05-06). The repo is
currently in a half-decommissioned state: `src/` is gone but root `package.json`
+ `tsconfig.json` still reference it (`npm run build` errors with TS18003 — no
inputs found). Documentation, harness wirings, agent contract files, and tests
all describe the legacy orchestrator. The READMEs at root and `cnk/` were
rewritten in commit `865778b` to frame chanakya as an agentic-OS substrate with
cnk as its current offering; the rest of the repo has not caught up.

This spec finishes the decommission: tags a legacy snapshot, deletes the dead
weight, restructures to npm workspaces, and creates an umbrella package that
matches the new framing.

## Goals

1. Repo `npm install && npm run build && npm test` green at root after PR1.
2. Workspaces layout: `packages/cnk/` + `packages/notify/` + (PR2)
   `packages/chanakya/` umbrella.
3. npm publication shape: `@sanchaymittal/chanakya` (umbrella) depends on
   `@sanchaymittal/cnk` (product) — both v1.0.0 / v0.1.0 respectively from PR2.
4. Single source of truth for agent contract: `AGENTS.md` (rewritten); no
   `CLAUDE.md` or `GEMINI.md` at repo root.
5. Legacy retrievable via `git tag v0.1.x-legacy`; not visible on `main`.

## Non-goals

- No code changes inside cnk or notify (just relocation).
- No MCP/daemon protocol changes — those landed in PR #391.
- No new features. This is decom only.
- No re-publish of the legacy `@sanchaymittal/chanakya@0.1.0` package; it
  remains on npm as a stale point-in-time release. PR2 ships `@1.0.0` as a
  major break.

---

## End-state file layout

```
chanakya/
├── packages/
│   ├── cnk/              ← was cnk/  (move via git mv, no edits)
│   │   ├── src/
│   │   ├── tests/
│   │   ├── schemas/
│   │   ├── scripts/
│   │   ├── package.json  ← name stays @cnk/relay (internal) OR renamed
│   │   │                   to @sanchaymittal/cnk — see PR2 §3
│   │   └── README.md
│   ├── notify/           ← was tools/notify/
│   │   ├── src/
│   │   ├── package.json  ← name stays @cnk/notify
│   │   └── …
│   └── chanakya/         ← NEW in PR2
│       ├── package.json  ← @sanchaymittal/chanakya@1.0.0 (umbrella)
│       └── README.md     ← short pointer to packages/cnk
├── docs/
│   └── superpowers/specs/   ← cnk-relevant specs only post-purge
├── AGENTS.md             ← rewritten in PR2
├── README.md             ← already rewritten in commit 865778b; PR2 tweaks workspaces
├── CHANGELOG.md          ← reset; v1.0.0 entry
├── LICENSE
├── package.json          ← workspaces declaration
├── tsconfig.json         ← root composite or no-op; cnk/notify use their own
└── .gitignore
```

Removed entirely (deleted on `main`, retrievable via tag):
- `old/` (1 MB, 12 dirs)
- root `tests/` (131 .ts files)
- `.claude-plugin/`, `.codex/`, `.opencode/`, `.ag/`
- `CLAUDE.md`, `GEMINI.md`
- legacy docs — see PR1 §2 for the kept-vs-deleted list

---

## PR1 — mechanical decom + workspace skeleton

Pure structural change. No package identity changes, no docs rewrite.

### 1. Tag legacy snapshot

Push the already-committed README rewrite (commit `865778b`, currently local-
only) to `origin/main` first so the legacy tag pins to the latest framing-
update commit:

```bash
git push origin main             # push 865778b README rewrite
git tag v0.1.x-legacy 865778b    # latest main HEAD pre-decom
git push origin v0.1.x-legacy
```

Alternative: tag at `origin/main` HEAD (currently `63df5e2`, PR #391 merge)
and let the README rewrite land as the first commit on the PR1 branch.
Default to the push-first path — the README is already self-contained and
approved, no reason to hold it inside the decom PR.

The tag is the sole recovery path after PR1 merges. After tag-push, all
deleted content is reachable via `git show v0.1.x-legacy:<path>`.

### 2. Deletions

```
old/
tests/                                                      # 131 legacy .ts
.claude-plugin/                                             # plugin.json + INSTALL.md
.codex/                                                     # INSTALL.md only
.opencode/                                                  # INSTALL.md + package.json + node_modules
.ag/                                                        # INSTALL.md only
docs/architecture.md
docs/cli.md
docs/harness.md
docs/observability.md
docs/mcp-server.md
docs/adding-an-agent.md
docs/tooling.md
docs/events.md
docs/deerflow-features.md
docs/p40-sqlite-removal-scope.md
docs/p41-cli-wrap-analysis.md
docs/p41-arch/                                              # full dir
docs/tasks/                                                 # full dir
docs/audits/                                                # full dir
docs/race28-fix-list.md                                     # legacy chanakya finding sweep
```

Kept in `docs/`:
- `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md`
- `docs/superpowers/specs/2026-05-08-cnk-mcp-to-daemon-migration-design.md`
- `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md`
- `docs/superpowers/specs/2026-05-09-chanakya-legacy-decom-design.md` ← this file
- `docs/cnk-fix-list-2026-05-08.md`
- `docs/end-to-end/` (if cnk-relevant — verify before delete)

Pre-PR-1 dated specs under `docs/superpowers/specs/` (2026-04-* and earlier
2026-05-* that describe the legacy orchestrator) — delete in PR1 unless flagged
as still load-bearing during the implementation step.

### 3. Workspace skeleton

```bash
git mv cnk packages/cnk
git mv tools/notify packages/notify
rmdir tools                        # if now empty
```

Root `package.json` → minimal workspaces shell:

```jsonc
{
  "name": "chanakya-monorepo",
  "private": true,
  "version": "0.0.0",
  "workspaces": ["packages/*"],
  "scripts": {
    "build": "npm run -ws --if-present build",
    "test": "npm run -ws --if-present test",
    "lint": "npm run -ws --if-present lint"
  },
  "license": "ISC"
}
```

- `private: true` so the root never publishes accidentally.
- No `bin`, no `main`, no legacy `files` entries.
- Old `dependencies` + `devDependencies` from the legacy orchestrator: drop entirely.
  Each package owns its own dep tree under `packages/cnk/package.json` and
  `packages/notify/package.json` (already true today).

Root `tsconfig.json` → either delete or replace with composite refs:

```jsonc
// Option A: delete tsconfig.json. Each package has its own.
// Option B: composite root for editor support:
{
  "files": [],
  "references": [
    { "path": "./packages/cnk" },
    { "path": "./packages/notify" }
  ]
}
```

Default to Option A (delete). Add Option B in PR2 only if editor tooling
requires it.

### 4. Imports + path references

The two surviving packages (`packages/cnk`, `packages/notify`) reference each
other via npm package names today (no relative paths across the boundary), so
the `git mv` is positionally inert. Verify with:

```bash
grep -rn "from '\\.\\./" packages/cnk/src packages/notify/src 2>/dev/null \
  | grep -E "(cnk|notify)/"
# expect: nothing crossing package boundaries
```

If anything turns up, fail PR1 review and convert to a workspace package
import (`@cnk/notify` → resolves through node_modules symlink).

### 5. Fix references in surviving content

- `cnk/README.md` (now `packages/cnk/README.md`): one inline reference to
  `cnk/README.md` — leave as-is; it's a self-reference, still correct from
  inside the package.
- Root `README.md` (commit `865778b`): change `cnk/` references to
  `packages/cnk/` and `tools/notify/` references (none — only mentioned
  abstractly) to `packages/notify/`. Repo layout block updates accordingly.
- Memory drawers under `~/.claude/projects/.../memory/` reference `cnk/src/...`
  paths; they're outside the repo and decay naturally — no edit.
- `entities.json`, `mempalace.yaml` at root — verify cnk-relevance, delete
  if legacy-only.
- `graphify-out/` — decommission; references legacy file structure. Either
  delete or rebuild post-restructure (`/graphify` skill). Default: delete in
  PR1, regenerate later if needed.
- `skills/` at root — keep `cavecrew/`, `caveman*` (utility skills, agent-
  agnostic). Delete `chanakya/`, `chanakya-usage/`, `spawn-agent.md`
  (decommissioned per existing CLAUDE.md note). Other skill dirs: delete if
  legacy-only on inspection.
- `hooks/`, `config/`, `bench/` (if present at root), `scripts/` — inspect
  per-file. Delete legacy orchestrator scripts; keep cnk-related and generic
  repo tooling.

### 6. Verification

```bash
npm install                   # workspaces resolve cnk + notify
npm run build                 # → npm run -ws --if-present build
npm test                      # → npm run -ws --if-present test
ls packages/cnk packages/notify
git tag --list v0.1.x-legacy  # confirm tag exists
git ls-tree -r HEAD | grep -E "^.*(old/|tests/|\\.claude-plugin/|\\.codex/|\\.opencode/|\\.ag/|GEMINI\\.md|CLAUDE\\.md)"
# expect: no matches
```

PR1 acceptance: all four checks green. Build + test parity with pre-PR1
state for cnk + notify (cnk had 423 tests last green, notify had 3).

### PR1 size estimate

Mostly `git mv` + `git rm -r`. Diff dominated by deletions; logic delta ≈ root
`package.json` rewrite + root `README.md` path tweaks. ~50 lines of net new
code, thousands of lines deleted.

---

## PR2 — umbrella package + docs + publish

Creative content + npm identity churn.

### 1. `packages/chanakya/` umbrella package

```jsonc
// packages/chanakya/package.json
{
  "name": "@sanchaymittal/chanakya",
  "version": "1.0.0",
  "description": "Agentic OS for coding agents — current product is cnk.",
  "license": "ISC",
  "repository": "github:sanchaymittal/chanakya",
  "keywords": ["agent","mcp","cli","cnk","orchestration"],
  "main": "index.js",
  "files": ["index.js","README.md"],
  "dependencies": {
    "@sanchaymittal/cnk": "^0.1.0"
  }
}
```

```js
// packages/chanakya/index.js
module.exports = require('@sanchaymittal/cnk');
```

```md
# @sanchaymittal/chanakya

Umbrella for the chanakya agentic OS. The current product is **cnk** —
re-exported from this package. New code should depend on `@sanchaymittal/cnk`
directly. See [packages/cnk/README.md](../cnk/README.md) for the surface.
```

Why an umbrella vs a deprecation tombstone: the new READMEs frame chanakya as
the substrate and cnk as the offering. An umbrella package matches that
framing in the npm tree (`@sanchaymittal/chanakya` resolves and works), and
keeps the published name useful as a stable handle — even though programmatic
consumers should pin `@sanchaymittal/cnk`.

### 2. Rename `packages/cnk` package

`cnk/package.json` currently declares `"name": "@cnk/relay"`. Rename:

```jsonc
{
  "name": "@sanchaymittal/cnk",
  "version": "0.1.0",
  …
}
```

Update inter-package consumers:
- `packages/notify/package.json` if it depends on `@cnk/relay` (verify)
- `packages/chanakya/package.json` (above)

`packages/notify/package.json` is `@cnk/notify`. Either:
- keep as `@cnk/notify` (stays an internal shim) — fine, but inconsistent
  with `@sanchaymittal/*` scoping; OR
- rename to `@sanchaymittal/cnk-notify` and re-publish.

Default: rename to `@sanchaymittal/cnk-notify` for consistency. One npm
namespace.

### 3. Doc rewrites

- `AGENTS.md` (root): rewrite from scratch. Cover: workspaces layout, where
  to add new code (always under `packages/`), per-package conventions
  (cnk = adapter pattern + daemon discipline; notify = small CLI), how to add
  a new adapter, how to wire a host agent (point at packages/cnk/README.md
  shim section). ~200 lines.
- `CLAUDE.md` (root): delete.
- `GEMINI.md` (root): delete.
- `README.md` (root): minor tweak from commit `865778b` — point repo layout
  block at `packages/cnk` and `packages/notify`. Add a one-line "Built from
  workspaces; see `packages/`" pointer. Keep the agentic-OS framing.

### 4. CHANGELOG reset

```md
# Changelog

## [1.0.0] — 2026-05-NN

### Breaking
- Legacy `chanakya run` orchestrator removed. The `@sanchaymittal/chanakya`
  package is now an umbrella that re-exports `@sanchaymittal/cnk`. Prior
  CLI-driver / scorer ensemble / per-task worktree behavior is no longer
  available; pin `@sanchaymittal/chanakya@0.1.0` for the legacy version.
- Repository restructured to npm workspaces. Source under `packages/cnk/`
  and `packages/notify/`.

### Added
- Umbrella package `@sanchaymittal/chanakya@1.0.0` for branding continuity.

### Removed
- `src/` (legacy orchestrator) — was already archived to `old/` in
  commit `1257ff4`; now deleted entirely. Retrievable via tag
  `v0.1.x-legacy`.
- Harness wiring directories: `.claude-plugin/`, `.codex/`, `.opencode/`,
  `.ag/`. Users wire their host agent against `cnk serve` directly per
  packages/cnk/README.md.

### Migration
- Replace `chanakya run "intent"` calls with `cnk dispatch --intent ...`.
- Replace `chanakya serve --stdio` MCP wirings with `cnk serve`.
- Replace `chanakya status` / `usage` / `tokens` with `cnk status` /
  `cnk usage --runId`.
```

History prior to v1.0.0 lives on the `v0.1.x-legacy` tag.

### 5. Publish

```bash
cd packages/cnk    && npm publish --access public  # @sanchaymittal/cnk@0.1.0
cd packages/notify && npm publish --access public  # @sanchaymittal/cnk-notify@<v>
cd packages/chanakya && npm publish --access public  # @sanchaymittal/chanakya@1.0.0
```

Order matters: cnk first (chanakya depends on it). Verify each with `npm view`
before next publish.

### 6. Verification

```bash
npm view @sanchaymittal/chanakya@1.0.0 dependencies
# expect: {"@sanchaymittal/cnk": "^0.1.0"}

# Smoke from a fresh tmpdir:
mkdir /tmp/chanakya-smoke && cd /tmp/chanakya-smoke
npm init -y
npm i @sanchaymittal/chanakya
node -e "console.log(Object.keys(require('@sanchaymittal/chanakya')))"
# expect: cnk public surface
```

### PR2 size estimate

~3 small new files (umbrella package), ~1 rename per package.json, ~200
lines of doc rewrite, CHANGELOG. Net code delta tiny; review density is in
the doc + identity changes.

---

## Risks + mitigations

| Risk | Mitigation |
|---|---|
| Existing `@sanchaymittal/chanakya@0.1.0` consumers upgrade to 1.0 and break | Major-version bump is the SemVer signal. CHANGELOG documents the pin path. |
| Deleted legacy docs were load-bearing for an open follow-up | `v0.1.x-legacy` tag — `git show v0.1.x-legacy:docs/<path>` still works. |
| Workspace `npm install` resolves wrong cnk version (npm vs local) | `packages/chanakya/package.json` declares `^0.1.0`; npm workspaces symlinks the local `packages/cnk` ahead of the registry copy. Verified by smoke. |
| Memory drawers reference `cnk/src/...` paths | Out of repo; not touched. They decay; new drawers will use `packages/cnk/src/...`. |
| `graphify-out/` regen is manual | PR1 deletes it; regenerate post-merge with `/graphify` skill if needed. Not blocking. |
| Hidden cross-package relative imports | PR1 §4 grep gate. Build will fail on red imports — caught before merge. |

## Open questions (resolve at implementation)

1. Is `tools/notify` the only thing under `tools/`? If extra files live there,
   address per-file before `rmdir tools`.
2. `entities.json`, `mempalace.yaml` — cnk-related or legacy? Inspect.
3. `bench/` at root (per package.json keywords mention) — present? Inspect.
4. `npm view @sanchaymittal/chanakya` — confirm latest published version
   (expected `0.1.0`) before publishing `1.0.0`. If the registry shows
   anything else, reconcile before PR2 publish step.

---

## Deliverables

PR1: `chore: decommission legacy chanakya, restructure to workspaces` —
single PR with the seven steps above. Reviewable as mostly mechanical.

PR2: `release: v1.0.0 — chanakya umbrella + cnk product` — single PR with
package rename + umbrella + docs + publish.

Both PRs target `main`. PR2 opens after PR1 merges + tag `v0.1.x-legacy` is
verified pushed to origin.
