# Phase 10: Token Tracking — Design Spec

**Date:** 2026-04-15
**Phase:** 10
**Status:** approved, pending implementation

## Goal

Full token observability for chanakya: track input, output, and cached tokens for every agent run — both spawned subagents (Gemini, Claude) and the harness orchestrator session (Claude Code). Surface data in `chanakya status` (summary) and `chanakya tokens <runId>` (detail).

## Background

Chanakya dispatches coding agents as subprocesses. Token data currently lives in agent stdout/stderr but is never captured. The existing `tasks.cost_tokens` column is a single unused integer. There is no way to observe cost or model efficiency across runs.

## Approach

Dedicated `token_usage` SQLite table. Subagent tokens auto-captured via output parsing in `Harness`. Harness orchestrator tokens self-reported via a new `report_tokens` MCP tool. Two CLI surfaces: summary in `chanakya status`, detail in `chanakya tokens <runId>`.

## Data Model

New table added to `src/memory/sqlite.ts` `initSchema()`:

```sql
CREATE TABLE IF NOT EXISTS token_usage (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id          TEXT    NOT NULL,
  task_id         TEXT,
  source          TEXT    NOT NULL,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  cached_tokens   INTEGER NOT NULL DEFAULT 0,
  ts              TEXT    NOT NULL,
  FOREIGN KEY (run_id) REFERENCES runs(id)
);
CREATE INDEX IF NOT EXISTS idx_token_usage_run_id ON token_usage(run_id);
```

**`task_id`:** nullable TEXT, no FK constraint — accommodates both `tasks.id` and `dag_tasks.task_id` without polymorphic hacks.

**`source` values:** `'subagent:gemini'` | `'subagent:claude-code'` | `'harness'`

Source is constructed as `'subagent:' + agent.name`. `GeminiAgent.name = 'gemini'` → `'subagent:gemini'`. `ClaudeAgent.name = 'claude-code'` → `'subagent:claude-code'`.

**Migration:** `tasks.cost_tokens` column is left in place but deprecated. New code writes only to `token_usage`. Display reads only from `token_usage`.

New sqlite functions:
- `insertTokenUsage(runId, taskId, source, tokens: { input, output, cached })` — single INSERT
- `getRunTokenSummary(runId)` — aggregate SUM per run
- `getRunTokenDetail(runId)` — per-task/per-source rows

## Capture Layer

**Timing clarification:** "Realtime" means stdout/stderr are consumed as they stream (listeners attached at process start), not buffered until exit. However, the token INSERT happens once at run completion — when the final usage summary event is available. Per-turn DB updates are not needed since agents emit cumulative totals in their final event.

### Gemini subagents (`gemini-agent.ts` + `harness.ts`)

Gemini CLI emits usage JSON to stderr at end of run. Current harness buffers only 10 stderr chunks for error reporting.

Changes:
- Remove the 10-chunk cap on stderr buffering — collect full stderr
- After `_waitForSignal` resolves, parse stderr for usage JSON
- Parse target: `{"usageMetadata":{"promptTokenCount":N,"candidatesTokenCount":N,"cachedContentTokenCount":N}}`
- Mapping: `promptTokenCount → input_tokens`, `candidatesTokenCount → output_tokens`, `cachedContentTokenCount → cached_tokens`
- On parse failure: log warning, insert zeros (do not throw)

### Claude subagents (`claude-agent.ts` + `harness.ts`)

Claude CLI with `--output-format stream-json` emits structured events to stdout, including a final result event with full usage.

Changes:
- Add `'--output-format', 'stream-json'` to `spawn('claude', [...])` args in `claude-agent.ts`
- Add `proc.stdout?.on('data', ...)` listener in `harness.ts` — accumulate stdout chunks
- After `_waitForSignal` resolves, parse stdout for result event
- Parse target: `{"type":"result","usage":{"input_tokens":N,"output_tokens":N,"cache_read_input_tokens":N}}`
- Mapping: `input_tokens → input_tokens`, `output_tokens → output_tokens`, `cache_read_input_tokens → cached_tokens`
- On parse failure: log warning, insert zeros

### Convergence point

Both paths write via the same call after signal resolution in `harness.ts`:

```typescript
insertTokenUsage(runId, taskId, `subagent:${agent.name}`, {
  input: parsedTokens.input_tokens,
  output: parsedTokens.output_tokens,
  cached: parsedTokens.cached_tokens,
})
```

`agent.name` is `'gemini'` or `'claude-code'` → source `'subagent:gemini'` or `'subagent:claude-code'`.

### Harness orchestrator (Claude Code session)

New MCP tool: `report_tokens`

```typescript
// src/tools/report-tokens.ts
export function makeReportTokens(runId: string) {
  return {
    name: 'report_tokens',
    description: 'Record token usage for the harness orchestrator session.',
    parameters: {
      input_tokens: { type: 'number', required: true },
      output_tokens: { type: 'number', required: true },
      cached_tokens: { type: 'number', required: false, default: 0 },
    },
    execute({ input_tokens, output_tokens, cached_tokens = 0 }) {
      insertTokenUsage(runId, null, 'harness', { input: input_tokens, output: output_tokens, cached: cached_tokens })
      return { ok: true }
    }
  }
}
```

Dumb primitive — no domain logic. The orchestrator (Claude Code session) calls it with its own usage numbers after a run completes. Must be registered in `ToolRegistry` alongside existing tools.

## Display

### `chanakya status` — per-run token summary

Append token line below existing run/task summary:

```
run abc123  [success]  "add auth middleware"
  tasks: 3 complete, 0 failed
  tokens: 12,400 in / 3,200 out / 800 cached  (gemini ×2, claude ×1)
```

Uses `getRunTokenSummary(runId)`. Source breakdown shown as compact `agent ×count` list. If no token data exists for a run, omit the token line entirely (backward compatible).

### `chanakya tokens <runId>` — per-task/per-source detail

New command at `src/cli/commands/tokens.ts`, registered in `src/cli/index.ts`:

```
Token usage — run abc123
─────────────────────────────────────────────────────
task         source             in       out    cached
─────────────────────────────────────────────────────
task-1       subagent:gemini   8,200   2,100      400
task-2       subagent:claude-code   3,400     900      200
task-3       subagent:gemini     800     200      200
(harness)    harness           5,100   1,200        0
─────────────────────────────────────────────────────
TOTAL                         17,500   4,400      800
```

Uses `getRunTokenDetail(runId)`. Rows ordered by `ts`. Harness row (task_id IS NULL) displayed as `(harness)`. Numbers formatted with comma separators.

## Files Changed

| File | Change |
|------|--------|
| `src/memory/sqlite.ts` | Add `token_usage` table to `initSchema`, add `insertTokenUsage`, `getRunTokenSummary`, `getRunTokenDetail` |
| `src/runtime/harness.ts` | Remove 10-chunk stderr cap; add stdout listener for Claude; parse tokens after signal; call `insertTokenUsage` |
| `src/agents/claude-agent.ts` | Add `--output-format stream-json` to spawn args |
| `src/tools/report-tokens.ts` | New file: `makeReportTokens` factory |
| `src/tools/index.ts` | Export `makeReportTokens` |
| `src/runtime/tool-registry.ts` | Register `report_tokens` tool |
| `src/cli/commands/tokens.ts` | New file: `chanakya tokens <runId>` command |
| `src/cli/index.ts` | Register `tokens` command |
| `src/cli/commands/status.ts` | Add token summary line to run display |

## Error Handling

- Parse failure (malformed JSON, missing fields): log warning to stderr, insert zero-token row — never throw, never break the run
- Missing token data for a run: display omits token lines silently
- `report_tokens` called with invalid args: MCP tool returns error, run continues

## Testing

- Unit: `insertTokenUsage` / `getRunTokenSummary` / `getRunTokenDetail` with in-memory SQLite
- Unit: Gemini stderr parser with fixture JSON (valid, malformed, missing fields)
- Unit: Claude stdout parser with fixture stream-json events (valid, malformed, partial)
- Unit: `report_tokens` tool execute fn
- Integration: full run with mock agent that writes fixture stderr/stdout → assert `token_usage` rows inserted
- Display: `chanakya tokens` output format snapshot test
