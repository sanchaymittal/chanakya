# Session Handover — Phase 37: Architecture Cleanup
updated: 2026-04-28
phase: 37
status: complete
last_completed: All 6 tasks merged (PRs #173/#176/#177/#179/#180/#182); main 447 tests passing (was 403 pre-phase, +44 net)
next_task: Phase 38 — fix T0 (chanakya dispatch broken: task_complete absent from sub-agent toolset) and T7 (auto-selection unknown-intent blocker)
active_prs: none
active_runs: none
working_dir: `/Users/sanchaymittal/github/chanakya`

## TL;DR

Architecture review on 2026-04-28 surfaced 5 high-leverage issues. Plan at `docs/superpowers/plans/2026-04-28-arch-cleanup.md`. Source review: `~/.claude/plans/chanakya-architecture-review.md`. Memory: `project_chanakya_arch_review_2026_04_28.md`. Most fixes are removals, not new code.

## Tasks (all merged)

| # | Title | PR | Headline |
|---|---|---|---|
| T1 | Collapse theatrical state machine | #173 | RunState 13→5; orchestrator ceremony stripped |
| T2 | Fix decision-cache invalidation | #176 | state-version token + `chanakya cache invalidate` + 10 byproduct test fixes |
| T3 | Unify CLI/MCP orchestration | #177 | `RunCoordinator.initialize/spawnTask/taskGraph`; ChanakayaStdioServer routes through coordinator |
| T4 | Delete coordinator sandbox | #179 | removed `_coordinatorSandbox` + `_mergeIntoCoordinator` (17 lines blocking `execFileSync`) |
| T5 | Retry/fallback ladder in dispatchOneTask | #180 | `for(attempt=1..3)` loop + `excludeAgents` + `decisionChain` |
| T6 | Sub-agent decomposition via register_task | #182 | wiring verified end-to-end + bootstrap hint + integration test + observer-server unhandled-rejection fix |

## Wave dependency graph

```
A (T1, T2 — parallel)
   │
   ▼
B (T3 — sequential, needs T1's state-machine shape)
   │
   ▼
C (T4 || T5 — parallel, both touch files T3 unified)
   │
   ▼
D (T6 — sequential, needs T4's clean coordinator)
```

## Source material

- Plan: `docs/superpowers/plans/2026-04-28-arch-cleanup.md`
- Review (local): `~/.claude/plans/chanakya-architecture-review.md`
- User framing memory: `feedback_chanakya_framing.md`
- Review memory: `project_chanakya_arch_review_2026_04_28.md`

## Pre-flight state (2026-04-28)

- Branch: main, clean
- Build: green
- Tests: 403/404 passing (1 setup error in `phase23-threads.test.ts` — pre-existing, not blocking)
- Last commit: 5390066 (docs cleanup, p36)

## T0 candidate — chanakya sub-agent dispatch broken end-to-end

**2026-04-28:** four parallel dispatches (T1+T2 × claude-code, T1+T2 × antigravity) all failed identically:
- `agent_started` event fires, then 5-min timeout with **0 `tool_call` events**
- `run_complete` payload: `status:failure, exit_code:null, signal:null`
- Claude stderr empty; ag stderr says `Running...` (process alive, looping, doing nothing useful)

Common factor is chanakya, not the agent — same shape across two transports (claude=stdio MCP, ag=HTTP MCP). Bootstrap content (`src/agents/bootstrap-content.ts`) is clean (PR #124 split worker vs orchestrator). Recent commits don't obviously touch the dispatch path. Suspects:

1. Per-run HTTP MCP server unreachable from sub-agent (`src/runtime/mcp-server.ts`)
2. Claude CLI 2.x flag-set drift breaking `subagent-mcp-stdio.js`
3. ag `.ag/mcp.json` not pointing the agent at the right URL

**Workaround for Wave A:** dispatch via Claude Code Agent tool (`isolation: "worktree"`), per memory `feedback_claude_agent_worktree_impl.md`. T1 + T2 implemented through that path; PRs and main merge proceed normally.

**T0 fix:** queued as the *next* phase task (after Wave A lands, before Wave B). Inline diagnosis carve-out applies — sub-agents can't fix the thing that prevents sub-agents from working.

## Discovered during dispatch (2026-04-28)

**T7 candidate (not yet dispatched):** `src/core/dispatch-one-task.ts:48-57` passes `config: {}` to `selectAgent`. Without `~/.chanakya/config.json` providing an `intents` map, `selectModel` at `src/agents/select.ts:50` throws `BlockerError('unknown-intent')` for any free-form prompt — auto-selection is currently broken end-to-end. Workaround used in Wave A dispatches: pin `--agent claude-code`. Real fix: load chanakya home config in `dispatchOneTask` (or accept `config` as input from the orchestrator), and gate the unknown-intent check behind `config.intents` actually being populated.

## Resume notes

If picking this up fresh:

1. Read `docs/superpowers/plans/2026-04-28-arch-cleanup.md`
2. Check `gh pr list` for any p37 PRs in flight
3. Wave A = T1 + T2 in parallel via `chanakya run` (different files, no conflicts)
4. After both Wave A PRs merge → dispatch T3 (single task)
5. After T3 → T4 + T5 parallel
6. After T4 → T6
