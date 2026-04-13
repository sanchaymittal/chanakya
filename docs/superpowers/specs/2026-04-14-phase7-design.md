# Phase 7 Design: Runtime Hardening, MCP UX, and Agent Bootstrap

**Date:** 2026-04-14  
**Status:** Approved  
**Scope:** chanakya — partial-status fix, security hardening, MCP response normalization, superpowers + mempalace hard requirement

---

## Overview

Phase 7 delivers four improvements to chanakya across three parallel PRs:

- **A+B (Run 1):** Harness timeout, body size cap, injection sanitization, isError fix
- **C (Run 2):** MCP response shape normalization, `get_run_status` enrichment
- **D (Run 3):** Agent bootstrap — superpowers + mempalace hard requirement

**Dispatch order:**
- Phase A: Run 1 (harness/mcp-server) + Run 3 (agents) in parallel — disjoint file sets
- Phase B: Run 2 (stdio-server UX) — after Run 1 merges to avoid conflict on `chanakaya-stdio-server.ts`

---

## Run 1: Runtime Hardening (A+B)

### Files touched
- `src/runtime/harness.ts`
- `src/runtime/mcp-server.ts`
- `src/runtime/chanakaya-stdio-server.ts`

### A: Partial-status fix + harness timeout

**Problem:** Gemini agents exit without calling `task_complete` on analysis tasks. The harness waits forever (`_waitForSignal` has no timeout — explicit comment in code: "no timeout"). Hung agents also block indefinitely.

**Fix:** `Harness.run()` accepts `timeoutMs: number = 300_000` (5 minutes). `_waitForSignal` adds a third resolution path:

```ts
setTimeout(() => finish('timeout'), timeoutMs)
```

On `'timeout'` reason:
- If `session.isComplete()` → treat as success (agent finished work, forgot to signal)
- Otherwise → return `{ status: 'failure', summary: 'Agent timed out after 300s' }`

This collapses the partial-status pattern: analysis tasks that exit cleanly are caught by the existing `process_exit` path; hung agents are killed by timeout.

### B: Security fixes

**Body size cap (`mcp-server.ts`):**

```ts
const MAX_BODY_BYTES = 1_048_576 // 1 MB
```

`readBody()` tracks accumulated byte length. If exceeded, rejects with HTTP 413 and destroys the request. Prevents OOM from malformed or adversarial payloads.

**Injection sanitization (`chanakaya-stdio-server.ts` — `_spawnReviewer`):**

- `prUrl` validated against `/^https?:\/\//` before interpolation. Fails with `{ status: 'failure', error: 'Invalid prUrl' }` if invalid.
- `criteria` capped at 2000 characters, newlines stripped before interpolation into intent string.

**`isError` fix (`chanakaya-stdio-server.ts` — `serve()`):**

Wrap `handleTool` in try/catch. Parse result JSON: if it contains `"status": "failure"` or a top-level `"error"` key, return `isError: true` to the MCP SDK caller. Currently hardcoded `isError: false` on all responses.

---

## Run 2: MCP UX Normalization (C)

### Files touched
- `src/runtime/chanakaya-stdio-server.ts`

### Normalized response envelope

All 5 tools return a consistent shape:

```ts
interface ToolResponse {
  status: 'success' | 'failure' | 'running'
  taskId?: string
  prUrl?: string
  diff?: string
  summary?: string
  error?: string
  // spawn_reviewer only:
  approved?: boolean
  comments?: string[]
}
```

### `get_run_status` enrichment

Currently returns `{ taskId, name, status, prUrl }` per task. Adds `summary`, `error`, and `diff` from the stored `TaskRecord`. Callers can read full task output without storing the original `spawn_agent` result.

### `spawn_reviewer` shape fix

Currently returns `{ taskId, approved, comments, prUrl }` — missing `status`. Aligned to envelope: `{ status, taskId, approved, comments, prUrl }`.

### Task dependency (descoped)

Exposing `register_task`/DAG at the stdio-server level requires wiring `RunBus` + `TaskGraph` into `ChanakayaStdioServer`. Deferred to Phase 8. Phase 7 keeps the flat model — callers sequence calls themselves.

---

## Run 3: Agent Bootstrap — Superpowers + Mempalace (D)

### Files touched
- `src/agents/index.ts`
- `src/agents/gemini-agent.ts`
- `src/agents/claude-agent.ts`
- `src/agents/bootstrap-content.ts` (new)

### `bootstrap()` on `CodingAgent` interface

```ts
interface CodingAgent {
  name: string
  available(): Promise<boolean>
  bootstrap(sandboxRoot: string): Promise<void>  // new — hard requirement
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
}
```

`Harness.run()` calls `await agent.bootstrap(sandbox.root)` before `agent.start()`. This is the single enforcement point — no subagent runs without bootstrap completing.

### `bootstrap-content.ts`

Single source of truth for both agents. Exports a constant `AGENT_BOOTSTRAP_RULES: string` containing:

```
HARD REQUIREMENTS — non-negotiable:
1. Before reading any file, query mempalace: use mempalace_kg_query or mempalace_search.
2. Before any implementation task, activate the relevant superpowers skill.
3. Save significant findings to mempalace via mempalace_diary_write or mempalace_kg_add.
4. These rules are not optional. Do not proceed with any task without following them.
```

### `GeminiAgent.bootstrap(sandboxRoot)`

1. Reads `~/.gemini/settings.json` (same pattern already in `start()`)
2. Extracts the `mempalace` MCP server entry from global config. If not present → throws `"mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent"` (fail-fast)
3. Writes merged `.gemini/settings.json` to `<sandboxRoot>/.gemini/settings.json` — includes both `chanakya` and `mempalace` server entries
4. Writes `<sandboxRoot>/GEMINI.md` — content: `AGENT_BOOTSTRAP_RULES` + mempalace tool usage patterns

### `ClaudeAgent.bootstrap(sandboxRoot)`

1. Reads `~/.gemini/settings.json` (or equivalent Claude config) for mempalace MCP entry. If not present → throws same error as above.
2. Stores mempalace MCP config on `this` for use in `start()`
3. Writes `<sandboxRoot>/CLAUDE.md` — content: `AGENT_BOOTSTRAP_RULES` + mempalace tool usage patterns
4. In `start()`: merges mempalace entry into the `--mcp-config` JSON alongside the existing `chanakya` entry

### Fail-fast behavior

If mempalace is not configured globally, bootstrap throws before the agent process is spawned. `Harness.run()` propagates this as `{ status: 'failure', summary: '<error message>' }`. This ensures the hard requirement is enforced — no silent degradation.

---

## Testing

**Run 1 tests:**
- `harness.test.ts`: timeout fires → failure when no task_complete; timeout fires → success when task_complete already set
- `mcp-server.test.ts`: body > 1MB → 413; body ≤ 1MB → 200
- `chanakaya-stdio-server.test.ts`: invalid prUrl → failure; criteria > 2000 chars → truncated/rejected; failure result → isError true

**Run 2 tests:**
- `chanakaya-stdio-server.test.ts`: `get_run_status` returns diff/summary/error fields; `spawn_reviewer` result includes `status` field

**Run 3 tests:**
- `gemini-agent.test.ts`: bootstrap writes GEMINI.md and merged settings.json; bootstrap throws when mempalace absent from global config
- `claude-agent.test.ts`: bootstrap writes CLAUDE.md; start() includes mempalace in --mcp-config
- `harness.test.ts`: bootstrap() called before start(); bootstrap failure → harness returns failure without spawning process

---

## Branches and PR naming

| Run | Branch | PR title |
|-----|--------|----------|
| 1 | `chanakya/phase7/task-1-runtime-hardening` | `fix(runtime): harness timeout, body cap, injection sanitization` |
| 2 | `chanakya/phase7/task-2-mcp-ux` | `feat(mcp): normalize response shapes, enrich get_run_status` |
| 3 | `chanakya/phase7/task-3-agent-bootstrap` | `feat(agents): superpowers + mempalace hard requirement via bootstrap()` |
