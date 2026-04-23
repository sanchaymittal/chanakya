# Phase: Production-Ready (2026-04-24 late-session handover)

## Status

**Spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (commit `dc32c92`)
**Plan:** `docs/superpowers/plans/2026-04-23-chanakya-production-ready.md` (commit `d0f5c92`)
**Dispatch briefs:** `docs/tasks/wave2-{t2,t3,t4}-*.md` (commit `629b20a`)

## PRs merged this session (2026-04-24)

| # | SHA | Title | Notes |
|---|---|---|---|
| 122 | `4a6b897` | feat(p23): session threads — multi-agent coordination infrastructure | Merged as-is (clean + mergeable); flagged spawn-gemini helper rewrite as follow-up |
| 124 | `405264a` | fix(bootstrap): split worker vs orchestrator rules to close dispatch leak | **Rebased to clean scope leak**: 14 `.claude/worktrees/agent-*` stubs (already gitignored on main via #120) + mis-bundled `tests/integration/opencode-mcp.test.ts` (T4 content) removed before merge |
| 125 | `423c034` | chore(release): npm publish prep v0.6.0 | Landed in parallel |
| 126 | `97037c2` | **fix(p0): share runId between orchestrator + RunCoordinator** | P0 RESOLVED — see below |
| 127 | `302446c` | test(t4): opencode MCP integration test gated on OPENCODE_INTEGRATION=1 | T4 landed from previously-stranded stash (309-line version, extracted via `git cat-file -p <blob>` from stash^3) |

**Open PRs at end of session: 0.** T3 dispatched in background (see "In flight").

## P0 resolved (PR #126)

**Root cause of silent-dispatch bug (previously localized between `run-coordinator.ts:104` and `:123`):** orchestrator and RunCoordinator each generated their own `uuidv4()` and called `createRun()` — producing two distinct run rows per invocation. User-visible runId (orchestrator's) saw only `state:*` FSM events. RunCoordinator's actual dispatch work (thread creation, agent spawn, task_complete events) landed under a SECOND runId that stayed `queued` forever. Orchestrator returned hardcoded `status: 'success'` + `summary: <intent verbatim>`, masking the split.

**Fix:**
- `RunCoordinator.execute()` accepts optional `runId`; skips `createRun` when caller supplied one
- `orchestrator.run()` passes its `runId` through + surfaces `coordResult.finalStatus` (was hardcoded)
- Coordinator thread id namespaced `coordinator:${runId}` (was literal `'coordinator'` — collided UNIQUE constraint on back-to-back runs; matches `feedback_chanakya_parallel_sqlite_race.md`)

**Smoke-verified:** two sequential `chanakya run --agent antigravity` runs both produced `task:registered` / `task:ready` / `task:running` / `agent_started` / `task_complete` / `run_complete` events under the user-visible runId. Second run did not collide. dag_tasks.status = completed with agent summary. **chanakya run dispatch channel now works end-to-end.**

**Test baseline:** 13 failed / 315 passed — same or slightly improved vs main baseline (15).

See `project_chanakya_p0_runid_drift_fix.md` for the durable pattern note.

## In flight

- **T3 (Gemini quota + exit code + enum sweep)** — dispatched 2026-04-24 late session via Claude Sonnet Agent (isolation=worktree, background). Brief at `docs/tasks/wave2-t3-gemini-quota-exit-code.md`. Branch `fix/p1b-gemini-quota-vs-failure`. Check `gh pr list --head fix/p1b-gemini-quota-vs-failure` to see if it landed.

## Not yet dispatched

- **T5 / T6 / T7** — gated on T3 (all touch `harness.ts` — sequence per plan)

## Parked — evaluate next session

- **Stash@{1}** `wip: p23-hardening (throw-invariant) + T4 opencode 309` still holds:
  - `src/tools/register-task.ts` — silent-null → throw on unknown parent threadId (invariant hardening, not needed for P0, optional)
  - `tests/unit/coordination-tools.test.ts` — pre-create thread row companion change
  - (T4 file already extracted + shipped in #127)
  - **Decision:** grep ALL `register_task` callers; if they all pre-create threads, land the throw as a separate hardening PR. If any don't, it'll break. Check whether it affects the P23 spawn-gemini helper failure flagged in #122 body.

## Next session pickup order

1. If T3 PR opened but not merged → review + merge.
2. If T3 not opened → check agent transcript, redispatch if needed.
3. After T3 merges, dispatch T5 → T6 → T7 in sequence (all touch harness.ts).
4. Decide stash@{1} throw-invariant.
5. `npm publish --access public` — one user-2FA command away per PR #125 + memory `project_chanakya_npm_publishable.md`.

## Memory updates this session

- `project_chanakya_p0_runid_drift_fix.md` (new) — P0 root cause + fix
- `feedback_git_stash_blob_extraction.md` (new) — extract single file from `-u` stash via `cat-file -p` on stash^3
- `project_chanakya_production_ready.md` (updated) — session state
- MEMORY.md index — 3 new pointers

## Key quotes from session

- User handover intro: "we need to get chanakya production ready. ideation, use any coding agent as harness and others as sub-agent (base proposition of the tool)."
- Advisor on approach: "Don't touch the stash yet. Keep it parked until P0 decision resolves — either the smoke shows P23 fixed it (stash becomes optional hardening + T4) or the smoke shows it persists (stash's throw-invariant may BE the fix, and you land it as the P0 PR)."
- Advisor on debugging: "Don't pre-debug. You started reading `run-coordinator.ts` and `harness.ts` and built a hypothesis before running the test. If the smoke passes, you've spent that context for nothing. Read only what the test output points at."
- Advisor on scope discipline: "Your plan bundles too much. That's the same anti-pattern that created #124's scope leak."
