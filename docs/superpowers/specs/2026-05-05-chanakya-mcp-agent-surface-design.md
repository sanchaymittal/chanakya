# Chanakya MCP-Agent Surface Design (Spec A)

**Date:** 2026-05-05
**Author:** brainstormed via Claude Code session, advisor-reviewed
**Scope:** small. Wire existing MCP server into harness, add 4 tools, rewrite the chanakya subagent. ~1-2 days impl.
**Out of scope (Spec B):** CLI sunset, adapter/runtime collapse, SQL/JSONL formalization, catalog single-source, terminal-emit dedup, scorer fold, version-literal grep, worktree consolidation. Brainstorm separately.

---

## Problem

Today's chanakya entry path from a Claude Code orchestrator session is `Bash(npx chanakya run …)` — either inline or wrapped by the `chanakya` subagent at `.claude/agents/chanakya.md`. The subprocess wrap layer carries multiple live bugs (memory references):

- `chanakya_run_wrap_preempts_brief_git_steps` — auto-PR-create races worker git steps → false success
- `zombie_smoke_processes` — orphaned child processes survive session exit
- `chanakya_cascade_broken_end_to_end_2026_05_04` — silent cascade death when model literals drift
- `gemini_stream_json_info_prefix_breaks_parser` — fragile parser
- `false_success_diagnostics` — salvage reports success at 0 commits

Independently, the host MCP server (`chanakya serve --stdio`, impl in `src/runtime/chanakaya-stdio-server.ts`) already exposes `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`. Server boots cleanly. **It is not registered with the harness in `~/.claude.json`** — so the MCP path is unused in practice.

## Goal

Make `Agent({subagent_type:'chanakya'})` the canonical chanakya-dispatch surface for Claude Code orchestrators. Subagent uses MCP tools (not Bash) to drive runs. Sonnet (or Haiku) wrapper picks agent / effort / skill / model from natural-language intent — extending the Agent-tool catalog beyond Anthropic-only models.

## Non-goals

- Replace the standalone `npx chanakya run` CLI entry (Spec B, deprecation later)
- Re-architect dispatchOneTask, RunCoordinator, agent adapters
- Change SQLite schema or JSONL event format

## Architecture (target shape)

```
Claude Code orchestrator session
└── Agent({subagent_type:'chanakya', prompt:'…'})
    └── chanakya subagent (model: claude-sonnet-4-6 OR claude-haiku-4-5)
        ├── parses [skill:] [model:] [agent:] [effort:] markers from prompt
        ├── decision tree v1 → picks agent + effort + skill
        └── calls mcp__chanakya__* tools
            └── chanakya stdio MCP server (per-Agent-call lifecycle)
                ├── start_run / dispatch
                ├── spawn_agent (blocks → returns summary/diff/PR)
                ├── tail (cursor stream)
                ├── cancel
                └── select (scorer expose)
```

Lifecycle note: stdio MCP server is spawned per MCP client connection. Each `Agent({subagent_type:'chanakya'})` invocation gets a fresh `chanakya serve --stdio` process (one per Agent call, **not one per repo**). Server lives for the duration of the subagent session, then exits. This is better than today's `Bash(chanakya run)` because:
- Server owns child worker procs; on exit, traps signal → cleans `.chanakya/worktrees/<runId>` → no orphans
- One stdio session per Agent call → bounded process count
- Structured RPC eliminates stdout-parsing fragility

It does not give us a single persistent daemon. That is Spec B if we ever need cross-session state continuity.

## Changes

### 1. Wire chanakya MCP into harness config

Add to user's `~/.claude.json` `mcpServers`:

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["/Users/sanchaymittal/github/chanakya/dist/cli/index.js", "serve", "--stdio"],
      "env": {}
    }
  }
}
```

Document in `docs/mcp-server.md` and add a one-shot install helper: `chanakya install --harness=claude-code` writes the snippet (idempotent).

### 2. Add 4 MCP tools to `chanakaya-stdio-server.ts`

#### `dispatch`

One-call wrapper around `start_run` + `spawn_agent` for the common case (single task, no DAG). Defaults `publishMode: 'pr'` for an Agent-driven workflow.

```jsonc
// input
{ intent: string, agent?: enum, model?: string, effort?: 'low'|'medium'|'high'|'xhigh',
  skill?: string, intentCategory?: enum, publishMode?: 'pr'|'none', baseBranch?: string }

// output
{ runId, taskId, status, prUrl?, diff, summary, artifacts, costUsd, durationMs, agentChain }
```

Internally: `createRun` + new `RunCoordinator` + `spawnTask` (same path as today's `spawn_agent`). The shape difference is one round-trip instead of two.

#### `cancel`

```jsonc
// input
{ runId: string, taskId?: string, reason?: string }

// output
{ status: 'success' | 'failure', cancelledTaskIds: string[], error?: string }
```

Triggers `RunCoordinator.cancel(runId | taskId)`. Implementation: send `SIGTERM` to worker procs via the existing process tracker, mark tasks `cancelled` in SQL, emit `task_cancelled` JSONL event.

#### `tail`

Cursor-based event stream. Replaces full-log `get_thread_events`.

```jsonc
// input
{ runId: string, since?: number, limit?: number }   // since = lastEventId; default limit 100

// output
{ events: Array<{id, ts, type, payload}>, nextCursor: number, terminalReached: boolean }
```

Implementation: read JSONL file at `.chanakya/events/<runId>.jsonl`, slice lines after byte-offset `since`. SQL fallback if JSONL absent. `terminalReached: true` when any `task_complete | task_failed | task_failed_max_turns | task_cancelled` event seen for the run's terminal task.

#### `select`

Expose `selectAgent` scorer deterministically. The Sonnet wrapper calls this once to seed its decision tree, then can override via prompt logic if intent has special hints.

```jsonc
// input
{ intent: string, hints?: { provider?, effort?, intentCategory?, exclude?: string[] } }

// output
{ agent: AgentName, model: string, effort: Effort, intentCategory: IntentCategory,
  reasoning: { scorerBreakdown: Record<string, number>, fallbackChain: AgentName[] } }
```

No side effects — pure function over scorer state + quota cache.

### 3. Schema gap fixes (`spawn_agent` enum)

Existing `spawn_agent` agent enum is `['gemini', 'claude-code', 'antigravity', 'auto']`. Missing `opencode` and `codex` despite catalog support. Fix to `['gemini', 'claude-code', 'antigravity', 'opencode', 'codex', 'auto']` and source from `SDK_ONLY_ADAPTERS` + `AGENT_CATALOG` so future drop-ins update automatically. Reference: memory `reference_sdk_only_adapters_constant.md`.

Add `effort` and `skill` params to `spawn_agent` and `dispatch` so the subagent can pass through what it picked.

### 4. Rewrite `.claude/agents/chanakya.md`

Replace the Bash-driven flow with MCP-tool flow. Key changes:

- **Model pin**: `model: claude-sonnet-4-6` (default) or `model: claude-haiku-4-5` (cheap-routing tier). Drop `model: inherit` — cost predictability requires explicit pin. Two subagent variants:
  - `chanakya` (default) → Sonnet, ~$0.05-0.20/dispatch (B-lifecycle wait+summarize)
  - `chanakya-fast` → Haiku, ~$0.005-0.02/dispatch (A-lifecycle fire-forget)
- **Tool surface**: `mcp__chanakya__dispatch`, `mcp__chanakya__tail`, `mcp__chanakya__cancel`, `mcp__chanakya__select`. No more Bash to chanakya CLI.
- **`[skill:] [model:] [agent:] [effort:]` parsing stays in subagent prompt** — that's the natural-language entry point. Don't move parsing into MCP server.
- **Decision tree v1** (in prompt):
  1. parse markers → seed pins
  2. if no agent pinned → call `mcp__chanakya__select({intent})` → use returned `{agent, model, effort}`
  3. dispatch via `mcp__chanakya__dispatch`
  4. tail loop until terminal — emit incremental status to caller via assistant text (Claude Code Agent shows this)
  5. on terminal: gather PR url + cost + diff → return structured summary
- **Pre-flight checks** (existing) — keep DB-health check, branch-on-origin check.
- **Constraints** (existing) — keep no-merge, no-checkout, no-inline-edits.
- **Skill resolution** — keep existing logic for loading skill body and prepending to brief.

Brief (final, after marker parse + skill prepend) goes into `intent` param of `dispatch`. No more inline shell quoting.

### 5. Cost telemetry

Wrapper subagent reads `mcp__chanakya__dispatch` response — already includes `costUsd` and `agentChain`. Surface in the return summary. Phantom-zero from today's chanakya usage table is a Spec B problem (re-route Anthropic wrapper inference into chanakya's own usage record).

## Cost model (per dispatch from harness)

| Tier | Wrapper model | Wrapper turns | Wrapper $ | Worker $ (avg) | Total |
|------|---------------|---------------|-----------|----------------|-------|
| `chanakya-fast` (Haiku) fire-forget | Haiku 4.5 | 2-3 | $0.001-0.005 | varies (free Gemini → $5 Anthropic-cascade) | $0.001 + worker |
| `chanakya` (Sonnet) wait+summarize | Sonnet 4.6 | 5-15 | $0.05-0.20 | varies | $0.05-0.20 + worker |
| `chanakya` (Sonnet) BG poll long run | Sonnet 4.6 | 10-30 | $0.10-0.50 | varies | $0.10-0.50 + worker |

Cost cap lever: model pin in `.claude/agents/chanakya*.md`. Two subagent files = two cost tiers exposed at the Agent tool level. Caller picks `chanakya-fast` for high-volume cron, `chanakya` for human-driven dispatch.

## Decision tree v1 (in subagent prompt)

```
intent = caller prompt minus [skill:] [model:] [agent:] [effort:] markers
pins = { skill?, model?, agent?, effort? } from markers

if pins.agent missing AND pins.model missing:
  selected = mcp__chanakya__select({intent, hints: pins})
  pins.agent = selected.agent
  pins.model = selected.model
  pins.effort = pins.effort or selected.effort

intent_brief = pins.skill ? load_skill_body(pins.skill) + "\n---\n## Your task\n" + intent : intent

result = mcp__chanakya__dispatch({
  intent: intent_brief,
  agent: pins.agent,
  model: pins.model,
  effort: pins.effort,
  skill: pins.skill,
  publishMode: 'pr'
})

# tail loop — only when wait+summarize tier
since = 0
while not result.terminalReached:
  events = mcp__chanakya__tail({runId: result.runId, since})
  emit_assistant_text(summarize_events(events.events))
  since = events.nextCursor
  if events.terminalReached: break

return structured_summary(result)
```

v2 enhancements deferred: read `~/.chanakya/quota.json` to skip exhausted providers, benchmark scorer override via local fine-tune, remember-last-cascade-pattern memoization.

## Verification

1. **Smoke test (manual, post-impl)**: add `chanakya` to `~/.claude.json` mcpServers → restart Claude Code session → call `Agent({subagent_type:'chanakya', prompt:'echo hello to /tmp/spec-a-smoke.txt'})` → verify file written, no orphan procs, PR created (or none, if `publishMode:'none'`).
2. **Unit tests** for each new MCP tool: input validation, happy path, error path.
3. **Integration test** in `tests/runtime/chanakaya-stdio-server.test.ts`: spawn server via stdio, send JSON-RPC for each tool, assert response shape.
4. **Cost tracking**: dispatch 5 trivial intents, verify `costUsd` returned by `dispatch` matches `chanakya usage --last 5` total.
5. **Lifecycle test**: dispatch + cancel mid-run → assert `cancelled` state in `get_run_status` and SIGTERM'd workers.

## Migration path

1. Spec A ships → `chanakya` subagent now uses MCP tools.
2. Existing `Bash(npx chanakya run)` invocations from human terminal continue to work — no breaking change to CLI.
3. Spec B (separate brainstorm) can later deprecate the CLI subprocess wrap.

## Open questions

- Should `dispatch` accept `tasks: Array<…>` to subsume `spawn_agents_parallel`? Lean: yes. Single tool, single mental model. Old tool kept for back-compat.
- Should the Sonnet wrapper invoke `Agent({subagent_type:'chanakya-fast', ...})` recursively when it determines a task is trivial? → adds another inference layer; reject for v1.
- Do we add a `~/.claude.json` snippet auto-installer or document only? → ship `chanakya install --harness=claude-code` for one-line install.

## Risks

- **MCP per-Agent-call lifecycle is per-process spawn**: not the persistent daemon some "zombie fix" claims imply. Fixes most zombie cases (server traps exit, cleans children) but does not fix all (e.g., parent kill -9 still orphans). Acceptable for v1.
- **Sonnet wrapper inference is parent-billed**: ~$0.05-0.20/dispatch. For high-volume users, document `chanakya-fast` (Haiku) as the default tier or add session-budget cap.
- **Drift between subagent prompt and MCP tool schema**: lock subagent prompt to a specific tool-version string, fail loudly on schema mismatch. Spec B candidate (registry).

## Out of scope but tracked

Spec B follow-ups (no impl in Spec A):
- CLI subprocess deprecation
- `src/runtime/*` ↔ `src/agents/adapters/*` collapse
- SQL ↔ JSONL formalization
- Catalog single-source (`agents.d/*.json` precedence)
- `chanakaya-stdio-server.ts` → `chanakya-stdio-server.ts` typo fix
- Terminal-emit dedup
- Scorer fold (availability → quota)
- Version literal grep+fix
- Worktree consolidation
- Phantom-zero cost telemetry routing

## File touch list (estimated)

- `src/runtime/chanakaya-stdio-server.ts` — +4 tool handlers, schema additions (~+200 LOC)
- `src/runtime/mcp-tools/dispatch.ts` (NEW) — extracted handler
- `src/runtime/mcp-tools/cancel.ts` (NEW)
- `src/runtime/mcp-tools/tail.ts` (NEW)
- `src/runtime/mcp-tools/select.ts` (NEW)
- `src/coordinator/run-coordinator.ts` — `cancel(runId)` method (~+30 LOC)
- `src/cli/commands/install.ts` (NEW) — harness config writer (~+80 LOC)
- `.claude/agents/chanakya.md` — full rewrite, model pin (~+150/-100 LOC)
- `.claude/agents/chanakya-fast.md` (NEW) — Haiku variant (~+80 LOC)
- `docs/mcp-server.md` — new tool docs (~+100 LOC)
- `tests/runtime/chanakaya-stdio-server-mcp-additions.test.ts` (NEW) — JSON-RPC integration tests for new tools
- `tests/coordinator/cancel.test.ts` (NEW)

Net: ~+800 / -100 LOC across ~10 files.

## Implementation plan handoff

Next step: invoke `superpowers:writing-plans` skill to break this spec into ordered, parallelizable implementation tasks. Each new MCP tool is independent of the others (parallel), subagent rewrite depends on tools landing (serial), install command + docs are last.
