# Wave 2 T3 — Gemini quota-vs-failure disambiguation + exit code capture

**Parent spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (§P1b)
**Parent plan:** `docs/superpowers/plans/2026-04-23-chanakya-production-ready.md` (§Task 3)
**Branch:** cut from `main` as `fix/p1b-gemini-quota-vs-failure`

## Baseline before your change (do NOT fix these)

`npm test -- tests/unit/` on current main: **4 failed / 225 passed**. The 4 reds are:
- `tests/unit/claude-agent.test.ts` × 1 — T2 scope, leave alone
- `tests/unit/gemini-adapter.test.ts > readGeminiRunTokens returns correct summed tokens` — T5 scope, leave alone
- `tests/unit/gemini-adapter.test.ts > readGeminiRunTokens returns null if chats dir missing` — T5 scope, leave alone
- `tests/unit/harness-token-capture.test.ts` × 1 — T5 scope, leave alone

Your delta must be: 4 → 4 red (no new reds, no improvements outside scope).

## Problem

**(a) Silent quota exhaustion:** Gemini free-tier quota exhausts without error — `gemini -m <model> -p <prompt>` exits 0 with empty stdout. Indistinguishable from genuine completion. Currently maps to generic `failure` in `src/runtime/harness.ts`.

**(b) Exit code discarded:** `harness.ts` `_waitForSignal` (line ~199–206) captures `proc.on('exit')` but discards the exit code. `run_complete` events never record exit codes, hiding adapter-level failure signal.

## Goal

1. Extend `run_complete` status enum to include `quota_exhausted` as a distinct value from `failure` / `success` / `partial`.
2. Adapter-level probe: when gemini one-shot exits with empty stdout AND no `tool_call` events recorded, run `gemini -p "hi" 2>&1` and grep stdout+stderr for `quota` (case-insensitive). If match, emit `status: 'quota_exhausted'`. Otherwise preserve existing `failure` path.
3. Cache the probe result per-process — quota state doesn't change mid-run; don't duplicate probes.
4. Capture exit code + signal from `proc.on('exit')` and pass through to `run_complete` event payload.

## Enum-consumer sweep (mandatory — per advisor)

Adding `quota_exhausted` changes the status enum. Every consumer must decide: handle explicitly, or fall through to a default. Do NOT silently default without a log.

Run: `grep -rn "'failure'\|'success'\|'partial'" src/ | grep -v test` — this finds the consumers.

Typical consumers to update:
- `src/runtime/session.ts` — event schema types, status union
- `src/cli/commands/replay.ts` — formatter for `run_complete`
- `src/cli/commands/usage.ts` — filter by status?
- `src/cli/commands/status.ts` — summary output
- `src/coordinator/run-coordinator.ts` — decision points
- Any TypeScript union type spelling these literals

For each: either explicitly handle `quota_exhausted` or note why fall-through is safe. Add a test case for the new status in at least one formatter (e.g., `replay` should print something distinct for `quota_exhausted`).

## Steps

1. Read `src/runtime/harness.ts` (esp. `_waitForSignal` + one-shot classification logic near line 131–162 and 199–206).
2. Read `src/agents/gemini-agent.ts` and `src/agents/quota.ts`.
3. Do the enum-consumer sweep now (before writing code). Note consumers to update.
4. TDD: write a test in `tests/unit/harness.test.ts` (or new `tests/unit/gemini-quota-probe.test.ts`) that:
   - Mocks gemini process to exit 0 with empty stdout, no tool calls
   - Mocks `execSync` for the quota probe to return a string containing 'quota exceeded'
   - Asserts the `run_complete` event has `status: 'quota_exhausted'`
   - Separate test: mocks probe to return non-quota string, asserts `status: 'failure'` (existing behavior preserved)
   - Separate test: asserts `run_complete` event includes `exit_code` and `signal` fields
5. Implement the probe + caching + exit-code capture in harness.ts + gemini-agent.ts.
6. Update all enum consumers identified in step 3.
7. Run full unit suite. Red count must stay at 4 (none of your tests should be red; the existing 4 T2/T5 reds persist).
8. Commit, push, open PR.

## Commit message

```
fix(gemini): surface quota_exhausted status + record exit code

Gemini free-tier quota exhausts silently (exit 0, empty stdout,
indistinguishable from success). Adds an adapter-level probe: when a
gemini one-shot exits with empty stdout and zero tool_call events, run
`gemini -p "hi"` and grep for "quota" in stdout/stderr. Match → emit
status: 'quota_exhausted' (new run_complete status). Probe result is
cached per-process.

Independently: harness.ts previously discarded the process exit code
from proc.on('exit'). Now captured and included in run_complete payload
as exit_code + signal. Enum consumers (replay formatter, coordinator,
session schema) updated to handle the new status explicitly.

Per 2026-04-23 production-ready plan (dc32c92 spec, d0f5c92 plan) §P1b.
```

## PR title

`fix(gemini): surface quota_exhausted status + record exit code`

## Verification contract (mandatory — per advisor)

After pushing, verify your work landed via:

```
gh pr list --head fix/p1b-gemini-quota-vs-failure
git log origin/fix/p1b-gemini-quota-vs-failure --oneline -5
```

Both must show your commit + open PR. Do not trust `chanakya run` status alone.

## Output

Report in ≤400 words:
- Git SHA + PR URL
- Red test count: before (4) / after (still 4)
- Files touched
- Enum-consumer sweep results: which files were updated, which were intentionally left (with reason)
- Confirmation that your new tests for `quota_exhausted` + `exit_code` are passing
