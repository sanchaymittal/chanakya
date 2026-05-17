# 2026-05-09 — chanakya legacy decommission design

**Status:** brainstorm-locked, awaiting plan + execution.
**Sequencing:** two PRs (mechanical, then identity+docs).
**npm state:** `@sanchaymittal/chanakya`, `@cnk/relay`, `@cnk/notify` all unpublished (verified 404 on registry 2026-05-09). No publish ceremony, no SemVer continuity story, no legacy users. Versions in `package.json` are placeholders.
**Reverts via:** git history. No legacy snapshot tag needed for the unpublished case; `git log --all` keeps deletions reachable.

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
2. Workspaces layout: `packages/daemon/` + `packages/notify/` + (PR2)
   `packages/chanakya/` umbrella shim.
3. Package identity prepared for future publish: `@sanchaymittal/chanakya`
   umbrella, `@sanchaymittal/cnk` product, `@sanchaymittal/cnk-notify`
   helper. Names settled, **no `npm publish` in this work**.
4. Single source of truth for agent contract: `AGENTS.md` (rewritten); no
   `CLAUDE.md` or `GEMINI.md` at repo root.
5. Legacy reachable via `git log --all`. No formal tag — nothing was published,
   no recovery story owed.

## Non-goals

- No code changes inside cnk or notify (just relocation).
- No MCP/daemon protocol changes — those landed in PR #391.
- No new features. Decom only.
- **No `npm publish`.** Versions in `package.json` are placeholders. When the
  first real release happens, version + publish are decided then.
- No legacy snapshot tag. Nothing on npm depends on it.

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
│       ├── package.json  ← @sanchaymittal/chanakya, private:true, placeholder version
│       └── README.md     ← short pointer to packages/daemon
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

### 1. Push prior commits to main

The two README/spec commits (`865778b` rewrite + `01b73bf` this spec) are
local-only. Push first so PR1 branches off a clean baseline:

```bash
git push origin main
```

No tag step. Nothing on npm; legacy is reachable via `git log --all` after
deletions land.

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
git mv cnk packages/daemon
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
  Each package owns its own dep tree under `packages/daemon/package.json` and
  `packages/notify/package.json` (already true today).

Root `tsconfig.json` → either delete or replace with composite refs:

```jsonc
// Option A: delete tsconfig.json. Each package has its own.
// Option B: composite root for editor support:
{
  "files": [],
  "references": [
    { "path": "./packages/daemon" },
    { "path": "./packages/notify" }
  ]
}
```

Default to Option A (delete). Add Option B in PR2 only if editor tooling
requires it.

### 4. Imports + path references

The two surviving packages (`packages/daemon`, `packages/notify`) reference each
other via npm package names today (no relative paths across the boundary), so
the `git mv` is positionally inert. Verify with:

```bash
grep -rn "from '\\.\\./" packages/daemon/src packages/notify/src 2>/dev/null \
  | grep -E "(cnk|notify)/"
# expect: nothing crossing package boundaries
```

If anything turns up, fail PR1 review and convert to a workspace package
import (`@cnk/notify` → resolves through node_modules symlink).

### 5. Fix references in surviving content

- `cnk/README.md` (now `packages/daemon/README.md`): one inline reference to
  `cnk/README.md` — leave as-is; it's a self-reference, still correct from
  inside the package.
- Root `README.md` (commit `865778b`): change `cnk/` references to
  `packages/daemon/` and `tools/notify/` references (none — only mentioned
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
ls packages/daemon packages/notify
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
  "version": "0.0.0",
  "private": true,
  "description": "Agentic OS for coding agents — current product is cnk.",
  "license": "ISC",
  "repository": "github:sanchaymittal/chanakya",
  "keywords": ["agent","mcp","cli","cnk","orchestration"],
  "main": "index.js",
  "files": ["index.js","README.md"],
  "dependencies": {
    "@sanchaymittal/cnk": "*"
  }
}
```

`version: 0.0.0`, `private: true` — placeholder until first publish decision.
The dep range `*` works fine for workspace symlink resolution; tighten when
publishing.

```js
// packages/chanakya/index.js
module.exports = require('@sanchaymittal/cnk');
```

```md
# @sanchaymittal/chanakya

Umbrella for the chanakya agentic OS. The current product is **cnk** —
re-exported from this package. New code should depend on `@sanchaymittal/cnk`
directly. See [packages/daemon/README.md](../cnk/README.md) for the surface.
```

Why an umbrella vs a deprecation tombstone: the new READMEs frame chanakya as
the substrate and cnk as the offering. An umbrella package matches that
framing in the npm tree (`@sanchaymittal/chanakya` resolves and works), and
keeps the published name useful as a stable handle — even though programmatic
consumers should pin `@sanchaymittal/cnk`.

### 2. Rename `packages/daemon` + `packages/notify` packages

Settle on the `@sanchaymittal/*` scope so future publish is unblocked. Both
packages stay `private: true` for now; versions are placeholders.

```jsonc
// packages/daemon/package.json
{
  "name": "@sanchaymittal/cnk",
  "version": "0.0.0",
  "private": true,
  …
}

// packages/notify/package.json
{
  "name": "@sanchaymittal/cnk-notify",
  "version": "0.0.0",
  "private": true,
  …
}
```

Update inter-package consumers:
- Anywhere `packages/daemon/src` or `packages/notify/src` references `@cnk/relay`
  / `@cnk/notify` by name (imports, README links, schemas) — rewrite.
- `packages/chanakya/package.json` umbrella dep (above).

Verify with `grep -rn "@cnk/" packages/` after the rename — expect zero hits.

### 3. Doc rewrites

- `AGENTS.md` (root): rewrite from scratch. Cover: workspaces layout, where
  to add new code (always under `packages/`), per-package conventions
  (cnk = adapter pattern + daemon discipline; notify = small CLI), how to add
  a new adapter, how to wire a host agent (point at packages/daemon/README.md
  shim section). ~200 lines.
- `CLAUDE.md` (root): delete.
- `GEMINI.md` (root): delete.
- `README.md` (root): minor tweak from commit `865778b` — point repo layout
  block at `packages/daemon` and `packages/notify`. Add a one-line "Built from
  workspaces; see `packages/`" pointer. Keep the agentic-OS framing.

### 4. CHANGELOG reset

```md
# Changelog

## Unreleased

### Removed
- Legacy `chanakya run` orchestrator. Was archived to `old/` in commit
  `1257ff4` (2026-05-06); now deleted entirely. Reachable via `git log --all`.
- Harness wiring directories: `.claude-plugin/`, `.codex/`, `.opencode/`,
  `.ag/`. Users wire their host agent against `cnk serve` directly per
  `packages/daemon/README.md`.
- Per-agent contract files `CLAUDE.md` and `GEMINI.md`. Single contract
  source is `AGENTS.md`.

### Added
- npm-workspaces layout: `packages/daemon/`, `packages/notify/`,
  `packages/chanakya/` (umbrella shim re-exporting cnk). All packages
  `private: true` until first publish decision.

### Migration (for any future legacy consumer)
- Replace `chanakya run "intent"` calls with `cnk dispatch --intent ...`.
- Replace `chanakya serve --stdio` MCP wirings with `cnk serve`.
- Replace `chanakya status` / `usage` / `tokens` with `cnk status` /
  `cnk usage --runId`.
```

`Unreleased` section since nothing is published. Convert to a real version
heading at first publish.

### 5. Verification (no publish)

```bash
npm install
npm run build
npm test
node -e "console.log(Object.keys(require('@sanchaymittal/chanakya')))"
# resolves through workspace symlink → cnk public surface
```

Publishing is deferred. When the first real release happens, decide versions,
flip `private: false`, and `npm publish` ordered (cnk → notify → chanakya).

### PR2 size estimate

~3 small new files (umbrella package), ~3 package.json renames, ~200
lines of doc rewrite, CHANGELOG. Net code delta tiny; review density is in
the doc + identity changes.

---

## Risks + mitigations

| Risk | Mitigation |
|---|---|
| Deleted legacy docs were load-bearing for an open follow-up | Reachable via `git log --all` — `git show <hash>:docs/<path>`. No tag needed since nothing was published. |
| Workspace `npm install` doesn't symlink correctly across rename | Both packages stay `private: true` with `version: 0.0.0`; npm workspaces resolves `@sanchaymittal/cnk` from `packages/daemon` regardless of registry state (registry returns 404 anyway, verified). |
| Memory drawers reference `cnk/src/...` paths | Out of repo; not touched. They decay; new drawers use `packages/daemon/src/...`. |
| `graphify-out/` regen is manual | PR1 deletes it; regenerate post-merge with `/graphify` skill if needed. Not blocking. |
| Hidden cross-package relative imports | PR1 §4 grep gate. Build fails on red imports — caught before merge. |
| `@cnk/relay` / `@cnk/notify` rename breaks an internal import I missed | PR2 §2 grep gate (`grep -rn "@cnk/" packages/` expects zero hits). Build fails red. |

## Open questions (resolve at implementation)

1. Is `tools/notify` the only thing under `tools/`? If extra files live there,
   address per-file before `rmdir tools`.
2. `entities.json`, `mempalace.yaml` — cnk-related or legacy? Inspect.
3. `bench/` at root (per package.json keywords mention) — present? Inspect.
4. (n/a — publish deferred. Re-confirm npm registry state at first publish.)

---

## Deliverables

PR1: `chore: decommission legacy chanakya, restructure to workspaces` —
single PR. Mostly mechanical (`git mv`, `git rm -r`, root `package.json`).

PR2: `chore: chanakya umbrella + @sanchaymittal scope rename + agent contract reset` —
single PR. Adds umbrella package, renames `@cnk/*` → `@sanchaymittal/*`,
rewrites `AGENTS.md`, deletes `CLAUDE.md` + `GEMINI.md`, resets CHANGELOG.
No publish.

Both PRs target `main`. PR2 opens after PR1 merges. First publish (versions,
tags, npm release) is a separate, future decision — out of scope here.
