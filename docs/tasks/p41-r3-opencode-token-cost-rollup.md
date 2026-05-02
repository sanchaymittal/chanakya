# P41-r3 follow-up: wire OpenCode SDK adapter `usage` events into chanakya token roll-up

**Status:** Open. Spotted during 2026-05-02 live smoke of PR #307.

## Problem

`chanakya run --agent opencode --adapter-tier sdk` succeeds end-to-end but emits:

```
[chanakya] opencode token counts unavailable — cost roll-ups for opencode runs will show $0 (F-13)
```

Origin: `src/runtime/token-parser.ts:99` — `parseOpencodeTokens` is a stub that returns zeros for the **CLI-tier** opencode dispatch. The new **SDK-tier** adapter inherits the same `$0` outcome because its `usage` events from `OpencodeAgentAdapter.start()` are appended to the session log but never aggregated into the `token_usage` SQLite table.

## Symptoms

- `chanakya status <runId>` shows 0 tokens for opencode runs.
- `chanakya tokens <runId>` shows zeros.
- `chanakya usage --last N` reports `$0` cost for any opencode run, distorting cross-agent comparisons.

## Root cause

Two distinct code paths, both broken:

1. **CLI tier** (`F-13` original): `parseOpencodeTokens(stdout)` in `src/runtime/token-parser.ts:87-99` is a stub. Needs to parse the final `assistant` or `result` NDJSON event from `opencode run --format json`.

2. **SDK tier** (P41-r3 introduced): `OpencodeAgentAdapter` translates OpenCode's `message.updated` event into a chanakya `{ type: 'usage', inputTokens, outputTokens, cachedTokens }` AgentEvent. `dispatch-one-task.ts` SDK branch appends these via `session.append('usage', ...)` (line ~297), but the `token_usage` table is populated by a separate aggregator that reads the parser output, not session events.

## Fix plan

### Track A — CLI tier (F-13 original)

1. Verify what `opencode run --format json` emits at completion. Capture a known sample.
2. Implement `parseOpencodeTokens` to extract `usage` from the final event.
3. Test with mocked NDJSON fixture.
4. Remove the F-13 warning.

### Track B — SDK tier (this task)

1. Add an aggregator path: when `dispatch-one-task` SDK branch sees `evt.type === 'usage'`, accumulate `inputTokens` / `outputTokens` / `cachedTokens` per (runId, taskId).
2. On terminal `done`/`error`, write the accumulated totals into `token_usage` table via the same writer the CLI tier eventually uses.
3. Suppress the F-13 warning specifically when `adapterTier === 'sdk'` (CLI-tier still warns until Track A lands).
4. Test: mocked adapter yielding 2 usage events + done → assert `getRunTokenSummary(runId)` returns the summed totals.

### Track C — pricing

OpenCode `usage` events do NOT include cost in dollars; they include token counts only. The cost roll-up needs a `(provider, model) → $/M tokens` table. For `opencode/opencode-zen` the cost is `$0` (free tier) — verify `src/bench/pricing.ts` (or equivalent) has an entry mapping `opencode-zen` to zero cost. For `anthropic/*` and `openai/*` models routed through OpenCode, the existing pricing table for the underlying provider should apply.

## Files to touch

- `src/runtime/token-parser.ts` — Track A
- `src/core/dispatch-one-task.ts` — Track B (accumulator in SDK branch)
- `src/memory/sqlite.ts` — possibly add a helper to upsert `token_usage` rows
- Pricing table file (TBD on inspection) — Track C

## Acceptance

- `chanakya run --agent opencode --adapter-tier sdk "..."` completes.
- `chanakya tokens <runId>` shows non-zero token counts.
- `chanakya usage --last 1` shows non-zero cost when the underlying model has pricing data; shows `$0` when the model is free tier (e.g. `opencode-zen`).
- F-13 warning suppressed on SDK path.
- Add a regression test: mocked SDK adapter yielding `{ type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 10 }` → DB has 100/50/10.

## Out of scope

- Rewriting the cost roll-up reporter — this task is plumbing only.
- Per-tool token attribution — chanakya currently aggregates per-task, keep that.

## Reference

- `docs/audits/2026-04-29-code-audit.md` §F-13 — original audit entry
- `src/agents/adapters/opencode.ts` — `translateEvent` `message.updated` case (already emits `usage` events)
- 2026-05-02 live smoke run id `56a83a2c-25b6-439d-9b0e-6416e8c01ec0` — last verified instance of the warning
