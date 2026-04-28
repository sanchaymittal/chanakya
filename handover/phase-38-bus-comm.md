---
phase: 38
status: partial
title: Bus / Inter-Agent Communication
---

# Phase 38 — Bus / Inter-Agent Communication

**Plan:** `~/.claude/plans/chanakya-bus-comm-review.md` (post-Phase 37 review)

## Merged 2026-04-28

| Item | PR | Commit | Description |
|---|---|---|---|
| Rec #1 — RunBus into Session ctor | [#186](https://github.com/sanchaymittal/chanakya/pull/186) | `9da8522` | RunBus 3rd ctor param; sub-agent events emit through bus; JSONL preserved; 10 tests |
| Rec #2 — claim_task + drift canary | [#187](https://github.com/sanchaymittal/chanakya/pull/187) | `a5d7221` | atomic SQL ready→running; canary SQL vs JSONL count at `_finishRun`; 13 tests |
| Rec #3 — Observer SSE from RunBus | [#188](https://github.com/sanchaymittal/chanakya/pull/188) | `4e31b7b` | `GET /events` SSE; wildcard `emit` override; cleanup on disconnect/terminal; 5 tests |
| T7 — gate unknown-intent | [#190](https://github.com/sanchaymittal/chanakya/pull/190) | `73cd178` | `loadChanakyaConfig` in dispatchOneTask; `BlockerError` gated on populated `config.intents`; secondary expertRouter TypeError fix; 5 tests |
| Rec #4 — `getEventsSince` cursor + SSE replay | [#191](https://github.com/sanchaymittal/chanakya/pull/191) | `eaf1e75` | SQL-canonical cursor; `?since=<id>` replay-then-live with subscribe-first dedup; 11 tests |
| T0 — claude-code tool surface | [#189](https://github.com/sanchaymittal/chanakya/pull/189) | `0d32a57` | `CHANAKYA_REPO_ROOT: process.cwd()` in MCP env; smoke-verified `tool_call` events fire (run `ea90ffb4`, 35s); 1 test |
| Naming standard | — | `e1203f8` | `<type>/p<N>-<id>-<slug>` branch + `<type>(p<N>/<id>):` commit/title; codified in skills/chanakya/SKILL.md |

Net so far: **6 PRs, 45 new tests, 480+ passing on main.**

## Outstanding from plan

- **Rec #5** Projections layer `src/runtime/projections/` (threadTree, spanTree, tokenRollup, stateTimeline) — ~half-day refactor
- **Rec #6** Pick one event store: SQL canonical, JSONL = derived projection short-term, drop long-term once SSE replaces `chanakya run-stream` tail target
- **Rec #7** `schema_version` in payloads + `docs/events.md` — ~1h
- **Rec #8** `shared_state` MCP tool — conditional on real demand

## Dispatch path used today

Chanakya-run dispatch broken across all four agents (auto/gemini/ag/claude-code). Pivoted to **Claude Agent tool with `isolation=worktree`** for all three implementations — documented escape valve. Phantom-file cleanup needed once after Rec #2 worker (per `feedback_agent_tool_worktree_bleed.md`); bytes matched origin so safe `rm` + pull recovered cleanly.

## Reviewer notes (non-blocking, recorded for follow-up)

- PR #186: bus.emit signature is `{taskId, threadId, payload}` single-arg; differs from `emitTask` positional. `BusEvent` union type doesn't enumerate the new sub-agent event names — listener-side audit recommended before adding subscribers.
- PR #187: race-test comment overclaims multi-process safety; SQLite WAL mode does not serialize cross-process writes. Atomic WHERE still wins via row-level lock; comment framing only.
- PR #188: `cleanup()` not idempotent (terminal handler invokes it then `res.end()` triggers `req.close` → second call). Currently safe via `indexOf` guard. No backpressure handling on `res.write()`. Worker test-count claim (475) was off by 5 (actual 470 + 1 pre-existing pre-PR fail).
