# Phase 37 — Architecture Cleanup

> **Source:** `~/.claude/plans/chanakya-architecture-review.md` (2026-04-28 review).
> **Memory:** `project_chanakya_arch_review_2026_04_28.md`.
> **Goal:** fix the five high-leverage issues from the review. Most fixes are *removals* — no new features.

## Task table

| # | Title | Files | Wave | Depends on |
|---|---|---|---|---|
| T1 | Collapse theatrical state machine | `src/core/orchestrator.ts`, `src/core/state-machine.ts`, tests | A | — |
| T2 | Fix decision-cache invalidation | `src/agents/select.ts`, `src/agents/decision-cache.ts`, tests | A | — |
| T3 | Unify CLI/MCP orchestration via `RunCoordinator` | `src/runtime/chanakaya-stdio-server.ts`, `src/coordinator/run-coordinator.ts`, `docs/architecture.md`, tests | B | T1 |
| T4 | Delete dead coordinator sandbox + merge logic | `src/coordinator/run-coordinator.ts`, tests | C | T3 |
| T5 | Bake retry/fallback ladder into `dispatchOneTask` | `src/core/dispatch-one-task.ts`, `src/agents/select.ts`, tests | C | T3 |
| T6 | Wire sub-agent decomposition via `register_task` | `src/coordinator/run-coordinator.ts`, `src/tools/register-task.ts`, prompt updates, tests | D | T4 |

Wave A tasks are parallel-safe (no file conflicts). Wave B is one task. Wave C is parallel-safe. Wave D is sequential.

---

## T1 — Collapse theatrical state machine

**Problem.** `src/core/orchestrator.ts:42-69` fires nine unconditional state transitions (`start_planning → planning_done → schedule → build_context → start_execution → start_review → approve → merge → start_learning → complete`). There is no planner, reviewer, or learner. `skipReview` is in the options interface but never read.

**Target states (post-change).** `queued → executing → reviewing? → completed | failed`.
- `executing` fires when `RunCoordinator.execute()` starts.
- `reviewing` fires only when `spawn_reviewer` is actually called (no synthetic transition).
- `completed` fires only when `coordResult.finalStatus === 'success'`.
- `failed` fires on `finalStatus === 'failure'` or thrown error.

**Changes.**
- Strip the 9-step ceremony in `src/core/orchestrator.ts:42-69`.
- Update `src/core/state-machine.ts` allowed transitions.
- Wire `skipReview` to gate the `reviewing` state (no-op if no reviewer dispatched anyway, but the flag should now be consumed).
- Update `resume()` (`src/core/orchestrator.ts:115-136`) to match the new pre-state list.
- Update Phoenix span mapping if it relies on dropped state-event names — see `src/observability/phoenix/eventToSpan.ts`.

**Tests.**
- New: `tests/unit/orchestrator-state-machine.test.ts` — assert that runs emit only the new states and never the dropped ones.
- Update existing `tests/unit/orchestrator.test.ts` (if any).

**Out of scope.** Phase 26 (Outcomes / `learning`) — when that phase ships, it will reintroduce a real `learning` state.

---

## T2 — Fix decision-cache invalidation

**Problem.** `src/agents/select.ts:106-111` builds a cache key from `(intent, effort, constraints, agents+models, benchVersions)`. Run outcomes are excluded; TTL is 24h. A model that failed yesterday gets re-selected today. Phase 35 adaptive scorers (Thompson, ε-random) are silently frozen by the cache.

**Changes.**
- Add a **state-version token** to the cache key. Store version in `src/agents/decision-cache.ts` (e.g. `getStateVersion()` reads a counter from SQLite or `~/.chanakya/cache/decision-state.json`).
- Bump version on:
  - `task:failed` → bump for `(agent, model, intent)` triple
  - `task:complete` with diff > 0 → bump (signals success)
  - Manual `chanakya cache invalidate` CLI subcommand (new) for explicit busting.
- Drop default TTL from 24h → 4h (covers cold-start latency without freezing exploration).
- Honor `--refresh` flag in `chanakya select` (already exists at `src/cli/commands/select.ts:21`).

**Tests.**
- New: `tests/unit/decision-cache-invalidation.test.ts` — failure event bumps version → cache miss; control case shows cache hit when no failures.

**Out of scope.** Implementing Thompson / ε-random scorers (Phase 35 proper).

---

## T3 — Unify CLI/MCP orchestration

**Problem.** `docs/architecture.md:51,63` says `ChanakayaStdioServer.spawn_agent` delegates to `RunCoordinator`. The code at `src/runtime/chanakaya-stdio-server.ts:230-235` calls `dispatchOneTask` directly, skipping `RunCoordinator` (and therefore `RunBus`, `TaskGraph`, `ObserverServer`, fan-out, resume).

**Changes.**
- In `ChanakayaStdioServer`:
  - Replace `_runOneTask` with a `RunCoordinator` instance per run.
  - `start_run` instantiates a `RunCoordinator`, holds the reference (Map<runId, RunCoordinator>).
  - `spawn_agent` calls `coordinator.spawnTask({ name, intent, agent, model, parentThreadId })` — new public method on `RunCoordinator` that registers a task in the existing graph and dispatches via the existing `_spawnTask` path. Returns the same `SpawnAgentResult` shape.
  - `spawn_agents_parallel` calls `coordinator.spawnTask` N times; coordinator handles concurrency.
  - `get_run_status` reads from coordinator's graph + bus state instead of the in-memory `_runs` Map.
- Remove `_runs` Map state from `ChanakayaStdioServer` (coordinator owns it now).
- Add `RunCoordinator.spawnTask(...)` public method (currently `_spawnTask` is private).
- Update `docs/architecture.md` — diagram + L63 prose now match reality.

**Tests.**
- Update `tests/integration/role-symmetry.test.ts` — assert that an MCP-spawned run emits the same state events as a CLI run (modulo planner/reviewer differences from T1).
- New: `tests/unit/stdio-server-coordinator.test.ts` — `spawn_agent` writes to the coordinator's graph; `get_run_status` reflects graph state.

**Risk.** This is the biggest behavioral change. Land T1 first so state-event expectations are stable.

---

## T4 — Delete dead coordinator sandbox + merge

**Problem.** `src/coordinator/run-coordinator.ts:48` creates `_coordinatorSandbox`. Its only use is `_mergeIntoCoordinator` (L329-344) which `git merge`s task branches into a worktree that `_cleanupAllSandboxes` deletes at end-of-run. Local-only, never pushed, no observable effect. Costs: extra worktree, blocking `execFileSync`, can fail the run on a merge conflict.

**Changes.**
- Delete `_coordinatorSandbox` field, `_coordinatorSandbox = await Sandbox.create(...)` calls, `_mergeIntoCoordinator`, the merge call in `_handleTaskComplete:230-238`.
- Replace `_coordinatorSandbox.branch` reference at L175 with `options.baseBranch ?? 'main'`.
- `_cleanupAllSandboxes` no longer needs the coordinator-sandbox cleanup branch.

**Tests.**
- Update any test that asserts a coordinator-sandbox worktree exists.
- New: `tests/unit/run-coordinator-no-coord-sandbox.test.ts` — successful run produces N worktrees (one per task) not N+1.

---

## T5 — Bake retry/fallback ladder into `dispatchOneTask`

**Problem.** `selectAgent` picks one agent at the top of the run. If it fails (timeout, empty stdout, quota exhaustion) the task is marked failed. Memory note `feedback_dispatch_fallback_ladder.md` documents the human pattern of "Gemini partial/0 in <10s → pivot to Claude+worktree." No code does it.

**Changes.**
- In `src/core/dispatch-one-task.ts`, wrap the `agent.start` → `harness.run` path in a loop:
  ```
  for attempt = 1..3:
    decision = await selectAgent({ ..., excludeAgents })
    output = await harness.run(decision.agent, ...)
    if output.status === 'success' return ...
    excludeAgents.push(decision.agent)
  return failure
  ```
- Surface `decision_chain: ['gemini@gemini-3-flash failed: empty stdout', 'claude-code@claude-sonnet-4-6 selected']` in the `DispatchOneTaskResult`.
- Cap attempts at config'd `dispatch.maxAttempts` (default 3).
- Honor a per-attempt budget so a hung agent doesn't burn the cap.
- Add `excludeAgents` parameter to `selectAgent` (`src/agents/catalog.ts`), threaded into `selectModel` (`src/agents/select.ts`).

**Tests.**
- New: `tests/unit/dispatch-one-task-retry.test.ts` — first agent fails, second succeeds, result has 2-entry decision chain.
- Update `tests/unit/dispatch-one-task.test.ts` to assert single-attempt path is unchanged.

---

## T6 — Wire sub-agent decomposition via `register_task`

**Problem.** `src/runtime/task-graph.ts` and `src/tools/register-task.ts` exist and are correct. `RunCoordinator._handleTaskComplete:240-249` already fans out blocked tasks when deps complete. But only one root task is ever registered (`run-coordinator.ts:62-74`). Decomposition has been "groundwork" for ~25 phases.

**Pick the simpler path: sub-agent-driven decomposition.**
- A sub-agent can call `register_task({ name, intent, depends_on })` from inside its session.
- The MCP toolset already routes this to the coordinator (verify via `src/runtime/tool-registry.ts`).
- The coordinator's existing fan-out logic picks up new tasks.

**Changes.**
- Verify `register_task` tool wiring end-to-end. Currently `tool-registry.ts` may not call back into the run's coordinator — `register_task` may be inert today. If so, add the wiring: `ToolSet` needs a `bus` + `graph` reference (see `tool-registry.assembleWithCoordination` at `src/runtime/tool-registry.ts` — already supports this via `dispatch-one-task.ts:43-45`).
- Update `WORKER_BOOTSTRAP_RULES` in `src/agents/bootstrap-content.ts` to mention `register_task` as a primitive sub-agents can use to fan out.
- Add a small integration test that registers two tasks and asserts they both run.

**Tests.**
- New: `tests/integration/decomposition.test.ts` — root task registers two children; both complete; graph has 3 nodes.

**Out of scope.** A planning-stage sub-agent that decomposes intents up-front. That's a bigger lift; the `register_task`-from-worker path covers the same ground for less code.

---

## Verification (after all six tasks land)

```bash
npm install && npm run build && npm test

# 1. State machine reflects reality (T1)
chanakya run "..."
chanakya replay <runId>            # should NOT show state:planning|reviewing|merged|learning unless real

# 2. Decision-cache invalidates on failure (T2)
chanakya select --intent X --json   # cache miss
# force a failure for that (intent, agent, model) triple
chanakya select --intent X --json   # cache miss again (version bumped)

# 3. MCP path emits same shape as CLI path (T3)
chanakya serve --stdio < /dev/null &
# In a host (Claude Code), call start_run + spawn_agent
chanakya replay <runId>            # state:executing + state:completed (or failed) — same as CLI

# 4. No coordinator sandbox (T4)
chanakya run "..."
ls .chanakya/worktrees/<runId>-*/  # only task worktrees, no "coordinator" entry

# 5. Retry ladder (T5)
# Force-kill gemini CLI mid-run; expect fallback to claude-code
chanakya replay <runId>            # decision_chain shows 2 entries

# 6. Decomposition (T6)
# Sub-agent calls register_task twice from inside its session
chanakya threads <runId>           # tree shows root + 2 children
```

## Branch + PR conventions

Per `skills/chanakya/SKILL.md`:
- Branch: `feat/p37-arch-cleanup-tN-<slug>` (e.g. `feat/p37-arch-cleanup-t1-state-machine`)
- PR title: `feat(p37): <task-N> <what>` or `refactor(p37): ...` for removals
- PR body: links this plan, marks the task number, lists changed files
