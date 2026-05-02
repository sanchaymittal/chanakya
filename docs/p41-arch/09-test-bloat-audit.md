# P41-r11 — Test bloat audit (post-CLI-sunset)

Status: **executed** (2026-05-03) — 8 test files (2,855 LOC) deleted in this PR; harness.ts itself + `--adapter-tier` flag deferred to follow-up PR.

## Methodology

Scanned all 107 test files under `tests/` for: imports of deleted CLI-agent modules
(`src/agents/{name}-agent.ts`), direct instantiation of `Harness` from
`src/runtime/harness.ts`, `describe.skipIf(process.env.CI)` blocks that produce zero
pipeline signal, and behavioral overlap with the new `tests/unit/agents/adapters/`
post-sunset suite.

---

## Findings — tests safe to delete

### Category A — Tests of deleted modules

**None found.**

The test files for the deleted CLI agents were already removed in PRs #328 and #329:

| Deleted test file | Deleted with |
|---|---|
| `tests/unit/gemini-argv.test.ts` (37 LOC) | PR #328 |
| `tests/unit/opencode-agent.test.ts` (229 LOC) | PR #328 |
| `tests/unit/antigravity-cli-agent.test.ts` (226 LOC) | PR #328 |
| `tests/unit/claude-agent.test.ts` (189 LOC) | PR #329 |
| `tests/unit/agent-model-interface.test.ts` (36 LOC) | PR #329 |

No remaining test file imports `src/agents/gemini-agent`, `src/agents/claude-agent`,
`src/agents/codex-agent`, `src/agents/opencode-agent`, or
`src/agents/antigravity-cli-agent`.

---

### Category B — Tests for harness.ts subprocess loop (Phase 5 follow-up)

`src/runtime/harness.ts` (493 LOC) is still compiled but its runtime path is
**unreachable in production**: every catalog agent now sets `defaultTier:'sdk'`
(PR #327), and `src/agents/catalog.ts:_makeAgent()` throws unconditionally
(PR #329 Phase 4). The `harness.run()` call at `src/core/dispatch-one-task.ts:416`
is only reached when `adapterTier='cli'` is explicitly forced — no production
invocation passes this flag.

These seven files test the subprocess loop directly (`new Harness()` — not mocked):

| File | LOC | What it covers |
|---|---|---|
| `tests/unit/harness.test.ts` | 196 | timeout, signal capture, bootstrap enforcement |
| `tests/unit/harness-oneshot-success.test.ts` | 296 | one-shot success guard, rolling-buffer cap; **also** `parseClaudeTokens` walk-from-end (lines 258–296) |
| `tests/unit/harness-stderr-capture.test.ts` | 288 | stderr → disk, eager-create for all adapters |
| `tests/unit/harness-token-capture.test.ts` | 126 | Gemini token capture to SQLite |
| `tests/unit/runtime/harness-gemini-streamjson.test.ts` | 435 | Harness + GeminiStreamJsonParser integration |
| `tests/unit/coordinator-cascade.test.ts` | 1154 | M.1/M.2/M.3 cascade (timeout, salvage, fallthrough, implicit-complete) |
| `tests/unit/gemini-quota-probe.test.ts` | 328 | quota-vs-failure disambiguation via Harness exit |

**Total Category B: 7 files, 2,823 LOC** — **deleted in this PR.**

**Rationale for deleting now (vs. waiting for harness.ts deletion):** holding tests of unreachable code in tree extends the tech-debt window for no benefit. The replacement coverage already exists in `tests/unit/agents/adapters/` (codex/opencode/antigravity/claude/gemini). Each contract dropped by the SDK path is dropped intentionally — porting them would re-add dead behavior or invent fake equivalents.

**Risk note — `coordinator-cascade.test.ts`**: This file tests the salvage, cascade
fallthrough, and implicit-complete contracts — semantics that exist at runtime (in
`dispatchOneTask`) but are now exercised through the SDK path, not the subprocess
loop. Before deleting, verify whether these behavioral contracts have equivalent
coverage in `tests/unit/dispatch-one-task.test.ts` and
`tests/unit/dispatch-one-task-retry.test.ts`. If not, port the critical cases (M.1
timeout, M.2 idle watchdog, M.3 implicit-complete) to those files first.

**Risk note — `harness-oneshot-success.test.ts`**: The `parseClaudeTokens
walk-from-end` describe block (lines 258–296) tests `src/runtime/token-parser.ts`,
not harness.ts. Extract these tests to `tests/unit/token-parser.test.ts` (or
`tests/unit/runtime/token-parser.test.ts`) before deleting the parent file.

---

### Category C — Redundant with SDK adapter coverage

**None found.**

The following files that might appear overlapping are **not** redundant:

- `tests/unit/claude-adapter.test.ts` (89 LOC) — tests `src/adapters/claude-adapter.ts`
  (the observability adapter that reads Claude session JSONL logs). Distinct from
  `tests/unit/agents/adapters/claude.test.ts`.
- `tests/unit/gemini-adapter.test.ts` (72 LOC) — tests `src/adapters/gemini-adapter.ts`
  (observability adapter, reads `~/.gemini/tmp/` run data). Distinct from
  `tests/unit/agents/adapters/gemini.test.ts`.
- `tests/unit/agents/adapter.test.ts` (38 LOC) — tests the `AgentEvent` union and
  `ModelId` type from `src/agents/adapter.ts` (the interface contract). Distinct from
  any per-adapter implementation tests.

---

### Category D — Stale CI-skipped (zero pipeline signal)

**None found.**

`tests/cli/run-banner.test.ts` mentions `[skipIf CI]` in a JSDoc comment (line 7)
describing a test that was removed. No actual `describe.skipIf` or `it.skip` calls
exist in any test file.

---

## Findings — keep but refactor

### R1 — `tests/unit/rolling-buffer.test.ts` (73 LOC)

Imports `RollingBuffer` via harness back-compat re-export
(`../../src/runtime/harness`). The tests are valid — `RollingBuffer` lives at
`src/runtime/rolling-buffer.ts`. When harness.ts is deleted (Phase 5), update the
import path:

```diff
-import { RollingBuffer } from '../../src/runtime/harness'
+import { RollingBuffer } from '../../src/runtime/rolling-buffer'
```

No behavioral change needed.

### R2 — `tests/unit/cli/run-adapter-tier.test.ts` (32 LOC) — **deleted in this PR**

Stale Commander default replica. Behavioral default already covered by
`tests/unit/catalog.test.ts` (which tests `getDefaultTier` for every catalog agent).

### R3 — Extract `parseClaudeTokens` tests — **NOT NEEDED**

Original recommendation was wrong. Verified by `grep -rn 'parseClaudeTokens|parseGeminiTokens|parseOpencodeTokens|extractGeminiTokensFromResult|RollingBuffer|GeminiStreamJsonParser' src/ | grep -v 'harness.ts|gemini-stream-json-parser.ts|token-parser.ts|rolling-buffer.ts'` returning empty: all six harness-private parsers have **zero live consumers** outside harness.ts itself. The tests die with the parent because the helpers being tested also die in Phase 5. No extraction needed.

---

## Findings — keep as-is

All of the following are valid post-sunset and should not be touched:

**Adapter tests (post-sunset coverage):**
- `tests/unit/agents/adapters/gemini.test.ts`
- `tests/unit/agents/adapters/gemini-mcp-transport.test.ts`
- `tests/unit/agents/adapters/codex.test.ts`
- `tests/unit/agents/adapters/opencode.test.ts`
- `tests/unit/agents/adapters/antigravity.test.ts`
- `tests/unit/agents/adapters/claude.test.ts`
- `tests/unit/agents/adapters/index.test.ts`

**SDK dispatch coverage:**
- `tests/unit/dispatch-one-task.test.ts` — SDK adapter dispatch
- `tests/unit/dispatch-one-task-retry.test.ts` (217 LOC) — retry/fallback ladder
  (uses inline mock `{ run: vi.fn() }`, not direct Harness instantiation)

**RunCoordinator tests that mock harness:**
- `tests/unit/resume.test.ts` (225 LOC) — `vi.mock` at line 29; tests resume behavior
- `tests/unit/phase23-threads.test.ts` (143 LOC) — `vi.mock` at line 23; tests thread semantics
- `tests/unit/dag-agent-inheritance.test.ts` (190 LOC) — `vi.mock` at line 33; tests agent inheritance
- `tests/unit/run-coordinator-no-coord-sandbox.test.ts` (143 LOC) — `vi.mock`; tests no coordinator sandbox
- `tests/integration/decomposition.test.ts` (146 LOC) — `vi.mock` at line 61; tests DAG fan-out

**Parser / runtime utilities:**
- `tests/unit/runtime/gemini-stream-json-parser.test.ts` (116 LOC) — standalone parser, no Harness

**Agent selection / scoring / catalog:**
- `tests/agents/` directory (all 11 files) — scorer unit tests, atomic-write, decision-cache, quota
- `tests/unit/catalog.test.ts` (169 LOC) — `getDefaultTier`, catalog entries

**Observability / bench / CLI command tests:**
- `tests/bench/` (4 files) — bench cache, ZeroEval provider, types
- `tests/cli/` (15 files) — CLI command unit tests
- `tests/observability/` (7 files) — analyzer, judge, Phoenix tailer, usage providers
- `tests/integration/sdk-token-accumulation.test.ts` (73 LOC) — Track B token persistence
- `tests/integration/role-symmetry.test.ts` (227 LOC) — role/intent symmetry

**CI guards:**
- `tests/ci/no-id-literals.test.ts` — enforces no model-id literals in `src/`

---

## Deletion budget summary

| Category | Files | LOC | Status |
|---|---|---|---|
| A — Deleted module tests | 0 | 0 | Already done (PRs #328/#329) |
| B — Harness subprocess tests | 7 | 2,823 | **Deleted in this PR** |
| C — Redundant adapter coverage | 0 | 0 | N/A |
| D — Stale CI-skipped | 0 | 0 | N/A |
| R2 — Stale Commander default replica | 1 | 32 | **Deleted in this PR** |
| **Total** | **8** | **2,855** | **Deleted in this PR** |

Deferred (separate follow-up PR):

| Item | Action |
|---|---|
| R1 `rolling-buffer.test.ts` import path | update `../../src/runtime/harness` → `../../src/runtime/rolling-buffer` when harness.ts is deleted in Phase 5 |
| `src/runtime/harness.ts` (493 LOC) | delete in Phase 5 |
| `src/cli/index.ts` `--adapter-tier` flag | remove in Phase 5 |
| `src/agents/catalog.ts` `_makeAgent` throw stub | remove in Phase 5 |
| `src/coordinator/run-coordinator.ts:11` unused `Harness` import | remove in Phase 5 |

---

## Resolutions

User directive 2026-05-03 ("we should remove the old test and just write new test if needed") resolved the four open questions as follows:

1. **`coordinator-cascade.test.ts` behavioral coverage gap.** No port. The SDK dispatch branch (`dispatch-one-task.ts:256-381`) intentionally drops M.1 implicit-complete (adapters emit explicit `done`), M.3 salvage (failures discard uncommitted work via `excludeAgents.push; continue`), M.11 push retry, M.12 URL scoping, M.13/M.14/M.16/M.17/M.22 branch+commit guards. These contracts were CLI-stdout-parsing artifacts; they have no equivalent semantics in the SDK path by design.

2. **SDK quota detection.** No replacement test added. The Gemini SDK adapter surfaces quota errors as typed `AgentEvent` `{ type:'error', kind:'rate_limit' }` events handled by the dispatch loop's `failureMsg` path. If a quota-specific behavioural assertion is later needed, it belongs in `tests/unit/agents/adapters/gemini.test.ts` — added when there's a real bug to fix, not speculatively.

3. **`run-coordinator.ts:11` unused `Harness` import.** Deferred to Phase 5 (with harness.ts deletion). Removing it now would leave `src/runtime/harness.ts` as a 493-LOC orphan with no remaining importer chain — easier to reason about cleanup as one atomic change.

4. **`harness-token-capture.test.ts` SDK overlap.** Confirmed: deleted with no replacement. SDK token persistence is locked in by `tests/integration/sdk-token-accumulation.test.ts` (73 LOC) which exercises the `dispatch-one-task.ts:319-326` `insertTokenUsage` path directly.
