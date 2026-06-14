# Audit 04 — Code Quality & Implementation

**Date:** 2026-06-14
**Method:** Health-lens review (type strictness, escape hatches, error handling, test shape, dead code, complexity, consistency). Surface gathered mechanically by a subagent; every load-bearing claim re-verified against source this session — including correcting one subagent error (it claimed root `ink` was "not declared"; it is, at [package.json:17](package.json:17), and is unused). Build is `tsc` per package; `npm test` = **1022 passed / 11 skipped / 0 TypeScript errors** this session.

---

## Verdict

**Implementation quality is high.** Strict TypeScript, near-zero type-escape hatches, disciplined error handling, almost no TODO debt, and no secrets or dead-code rot. The codebase reads like it was maintained, not accreted. The gaps are *hygiene and tooling*, not correctness: **no linter/formatter is configured**, a few strictness flags are off, two adapters are large, one type is duplicated-with-drift, and the published package's name doesn't match its directory.

| Dimension | State |
|---|---|
| TypeScript strictness | ✅ `strict: true`; ⚠️ two stricter flags off |
| Type-escape hatches | ✅ Very low (0 `@ts-ignore`) |
| Error handling | ✅ Swallows all justified |
| Test coverage | ✅ 134 test files; a few complex files only indirectly covered |
| TODO/dead-code debt | ✅ 2 TODOs; one dead devDep **(removed this PR)** |
| Lint/format tooling | ❌ **None configured** |
| Complexity / consistency | ⚠️ 2 big adapters; type drift; pkg-name≠dir |

## 1. Strengths (verified)

- **Strict TS on.** `tsconfig.base.json` sets `strict: true` + `noEmitOnError` ([tsconfig.base.json:6](tsconfig.base.json:6)); all packages inherit it. Build fails on any type error.
- **Almost no escape hatches.** **Zero `@ts-ignore` / `@ts-expect-error`** in the entire `src` tree. `as any` appears ~12 times, concentrated at adapter integration boundaries and `catch` blocks; `as unknown as` ~6 times as defensive narrowing. Low and localized.
- **Disciplined error handling.** ~21 empty/swallowing catches, and every one is a justified cleanup/race/signal-safety case (chmod, unlink, datasync, pidStore removal, SIGKILL-after-timeout, socket destroy). No data-loss or logic swallows.
- **Negligible TODO debt.** Two TODOs total, both the same spec-anchored item in `opencode.ts` (§3).
- **No dead code / no unused runtime deps.** Spot-checks of daemon + adapters deps all resolve to real imports. (The one dead dependency was a *dev* dep — §2.)

## 2. Findings (prioritized)

**P2 — No linter or formatter is configured.** `npm run lint` is a no-op (`--if-present` matches nothing); there is no ESLint/Biome/Prettier config in the repo. Type-checking + tests are the only automated gates. For an OSS project inviting contributors, a linter (consistency, unused vars, no-floating-promises) and a formatter are table stakes. *Recommendation:* add Biome (fast, single-tool lint+format) or ESLint, wire a `lint` script per package, and add it to CI.

**P2 — Two stricter TS flags are off.** `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are not set ([tsconfig.base.json](tsconfig.base.json)). The first in particular would catch real array/record access bugs (there are non-null assertions on indexed access, e.g. `usage.ts`, `subagent-store.ts`). *Recommendation:* enable `noUncheckedIndexedAccess` and fix the fallout incrementally.

**P2 — `AgentEvent` is defined twice with drift.** The canonical producer type is [adapter.ts:24](packages/adapters/src/adapter.ts:24); the TUI redefines a looser consumer variant at [tui/render/types.ts](packages/daemon/src/tui/render/types.ts) (optional fields + extra `role`/`adapter`/`model`, plus `user_prompt`/`subagent_started`). It's intentional, but two hand-maintained copies of the same event union drift over time. *Recommendation:* derive the TUI view from the canonical type (extend/Pick) instead of redefining.

**P3 — `cnk run --agent opencode` has two open streaming TODOs.** [opencode.ts:749 and :763](packages/adapters/src/adapters/opencode.ts:749): "surface delta as `message` events for streaming UX (see spec §7 D8)." OpenCode shows no live streaming output. Track as a feature gap.

**P3 — One adapter exceeds 800 LOC.** `gemini.ts` (1031) is justified by external-integration/event-translation complexity, but remains a candidate for splitting (parser vs lifecycle vs usage). The Antigravity adapter was later reduced to a thin official-`agy` wrapper.

**P3 — Complex files only indirectly tested.** `usage.ts` (624 LOC, token/cost aggregation) and `cli.ts` (route table) have no dedicated unit test, only integration coverage. Usage/cost math is exactly the kind of logic that benefits from focused unit tests.

**P3 — Package name ≠ directory.** `@sanchaymittal/cnk` lives in `packages/daemon/` (every other package is `@sanchaymittal/cnk-<dir>`). Also raised in audit 02; listed here as a consistency smell.

## 3. What this PR fixes

- **Removes the dead root `ink` devDependency.** It was declared ([was package.json:17]) but never imported anywhere in `src`/tests/config (the TUI uses `@opentui/react`). Removed + lockfiles reconciled. `npm audit` stays **0 critical / 0 high**; build + full suite green. The later official-`agy` Antigravity adapter removed the remaining private-wrapper `ink@3` transitive.
- `docs/audits/04-code-quality.md` (this file).

## 4. Deferred to follow-up issues

- Add a linter + formatter (Biome/ESLint) and a real `lint` script + CI gate.
- Enable `noUncheckedIndexedAccess` (and consider `exactOptionalPropertyTypes`); fix fallout.
- Derive the TUI `AgentEvent` view from the canonical `adapter.ts` type to stop drift.
- Close the two `opencode.ts` streaming-delta TODOs (spec §7 D8).
- Add focused unit tests for `usage.ts` cost/token aggregation.
- Split `gemini.ts` / `antigravity.ts`; rename `packages/daemon` → `packages/cnk` (with audit 02).
