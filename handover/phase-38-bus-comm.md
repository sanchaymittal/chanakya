---
phase: 38
status: partial
title: Bus / Inter-Agent Communication
---

# Phase 38 — Bus / Inter-Agent Communication

**Plan:** `~/.claude/plans/chanakya-bus-comm-review.md` (post-Phase 37 review)

## Top-3 recommendations — all merged 2026-04-28

| Rec | PR | Commit | Description |
|---|---|---|---|
| #1 — Inject RunBus into Session ctor | [#186](https://github.com/sanchaymittal/chanakya/pull/186) | `9da8522` | RunBus 3rd ctor param on Session; sub-agent `tool_call`/`tool_result`/state/`agent_stderr` events emit through bus after SQL+JSONL writes; JSONL bytes preserved; 10 new tests |
| #2 — `claim_task` atomic + dual-store drift canary | [#187](https://github.com/sanchaymittal/chanakya/pull/187) | `a5d7221` | atomic SQL `UPDATE WHERE status='ready'`; loser gets refusal with current state; drift canary at `_finishRun` (SQL.task_count vs JSONL.task_complete count); 13 new tests |
| #3 — Observer SSE sourced from RunBus | [#188](https://github.com/sanchaymittal/chanakya/pull/188) | `4e31b7b` | `GET /events` SSE on ObserverServer via wildcard `emit` override on RunBus; cleanup on disconnect + terminal state; 5 new tests |

Net: 28 new tests, 470+ passing on main.

## Outstanding from plan (Recs #4-8)

- **#4** `getEventsSince(runId, sinceId)` cursor API — ~1h
- **#5** Projections layer `src/runtime/projections/` (threadTree, spanTree, tokenRollup, stateTimeline) — ~half-day refactor
- **#6** Pick one event store: SQL canonical, JSONL = derived projection short-term, drop long-term
- **#7** `schema_version` in payloads + `docs/events.md` — ~1h
- **#8** `shared_state` MCP tool — conditional on real demand

## Independent backlog discovered today

- **T0** chanakya dispatch broken: `claude-code` agent_started + 5min idle timeout, 0 tool_call events; `task_complete` absent from MCP tool surface in worker session. Per `feedback_claude_code_subagent_regression_2026_04_28.md`.
- **T7** auto-selection blocker: `dispatchOneTask` passes `config:{}` → `selectModel` throws `BlockerError('unknown-intent')`. `--agent <name>` pin bypasses. Per `project_chanakya_phase37_dispatch.md` line 82-90.
- ag + gemini both at 429 quota 2026-04-28. Need quota recovery or paid keys for those agents.

## Dispatch path used today

Chanakya-run dispatch broken across all four agents (auto/gemini/ag/claude-code). Pivoted to **Claude Agent tool with `isolation=worktree`** for all three implementations — documented escape valve. Phantom-file cleanup needed once after Rec #2 worker (per `feedback_agent_tool_worktree_bleed.md`); bytes matched origin so safe `rm` + pull recovered cleanly.

## Reviewer notes (non-blocking, recorded for follow-up)

- PR #186: bus.emit signature is `{taskId, threadId, payload}` single-arg; differs from `emitTask` positional. `BusEvent` union type doesn't enumerate the new sub-agent event names — listener-side audit recommended before adding subscribers.
- PR #187: race-test comment overclaims multi-process safety; SQLite WAL mode does not serialize cross-process writes. Atomic WHERE still wins via row-level lock; comment framing only.
- PR #188: `cleanup()` not idempotent (terminal handler invokes it then `res.end()` triggers `req.close` → second call). Currently safe via `indexOf` guard. No backpressure handling on `res.write()`. Worker test-count claim (475) was off by 5 (actual 470 + 1 pre-existing pre-PR fail).
