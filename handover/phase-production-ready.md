# Phase: Production-Ready (2026-04-23 session handover)

## Status

**Spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (commit `dc32c92`)
**Plan:** `docs/superpowers/plans/2026-04-23-chanakya-production-ready.md` (commit `d0f5c92`)
**Dispatch briefs:** `docs/tasks/wave2-{t2,t3,t4}-*.md` (commit `629b20a`)

## PRs

| # | Title | State |
|---|---|---|
| 116 | ag chat → ag run adapter (Task 1 src fix) | MERGED |
| 118 | Archive stale claude-code fix tasks (T8) | **MERGED 2026-04-23** |
| 119 | Registry + usage-command test baseline + Task 1 orphan rescue (P1d) | MERGED |
| 124 | Bootstrap worker-leak fix (T2) | **OPEN — SCOPE LEAK** (14 `.claude/worktrees/agent-*` dirs erroneously added; substance correct; rebase or add to `.gitignore`) |

Not tackled yet by Phase 1 work:
- #120 `wip/stranded-recovery` — recovery-hook's auto-PR containing partial orchestrator fix work; **investigate before merging**
- #122 `feat/p23-session-threads-v2` — orthogonal
- #123 `chore/release-0-6-0` — orthogonal

## Completed tasks

- **T1 (Sonnet worktree):** PR #116 merge + bd248fc cherry-picked via #119
- **T8 (Haiku worktree):** PR #118 merged
- **P1d inline:** PR #119 merged. Baseline 9 red → 4 red (all Wave 2 (a)-category)
- **T2 (Haiku worktree):** PR #124 open, scope leak

## Not yet dispatched / in progress

- **T3** — Gemini quota-vs-failure + exit code + enum-consumer sweep. Held for Sonnet reset (22:10 IST 2026-04-23). Needs judgment — do not Haiku.
- **T4** — Opencode MCP integration test. Dispatched via Haiku but no PR landed. Redispatch.
- **T5/T6/T7** — Held until T3 merges (all touch `harness.ts` — sequence per plan).

## Blocking bug discovered — NEW P0

**Orchestrator silent-fail:** `chanakya run --agent <any>` returns `status=success` with summary echoing intent, but NO agent is actually spawned. Evidence: run IDs `0d8f6b0e-fe11-43b6-81a3-ffbc6e5fac8c`, `78a81dcf-6f3f-482d-9cfb-87be9d665826`, `9fc6138a-bce4-48f4-941f-a62c3781e09f` have only `state:*` events, zero `agent_started`, zero `task:running`, zero file artifacts.

**Localization:** `selectAgent('antigravity', ...)` returns OK when invoked directly (`node -e` test). Bug is between `run-coordinator.ts:104` (selectAgent) and `:123` (harness.run). Candidates: `Sandbox.create` (L89), `ToolRegistry.assembleWithCoordination` (L93), `getThread`/`getRun` DB calls (L95-97).

**Recovery chain partial:** Cherry-picks of `05b6d6e` + `b49881e` + `f311842` + `10018bf` onto branch `fix/orchestrator-dispatch-regression` build clean but smoke still fails. f311842 (restore agent/model options on execute) wasn't the full fix. Keep branch for eventual rebase.

**Consequence:** chanakya-run as dispatch channel is unusable until fixed. All Wave 2 execution routed through Agent tool + worktree isolation instead.

## Other findings this session

- `feedback_chanakya_parallel_sqlite_race.md` — parallel `chanakya run` fails `UNIQUE constraint: threads.id`. Even after orchestrator P0 is fixed, must serialize OR partition DB per run.
- `feedback_orchestrator_branch_drift.md` — recovery hook auto-switches orchestrator session's `main` to `wip/stranded-recovery`. Today's hook was actually trying to preserve the orchestrator-fix WIP — don't fight it. Verify branch in the same bash chain as any commit/push.
- `feedback_inline_test_fix_carveout.md` — narrow carve-out from harness discipline for advisor-diagnosed test-mock drift when sub-agent fallback exhausted.
- `feedback_git_stash_cross_branch_pollution.md` — `git stash --include-untracked` before branch switch commingles with pre-existing stashes.

## Next session pickup order

1. Decide PR #124 scope leak: either rebase the PR to drop `.claude/worktrees/agent-*` or add `.claude/worktrees/` to `.gitignore` in a separate commit on that PR.
2. Investigate PR #120 contents vs `backup/stranded-recovery-2026-04-23` — determine if merging #120 is safe or if a cleaner fix PR is needed.
3. Orchestrator P0: debug the setup-path silent-fail (candidates listed above) and ship a real fix PR. This unblocks chanakya-run as dispatch channel.
4. Redispatch T4 (Haiku or Sonnet worktree).
5. Dispatch T3 via Sonnet once rate-limit resets (22:10 IST 2026-04-23).
6. Wave 2b/c/d sequence: T5 → T6 → T7 after T3 merges.

## Key quotes from session

- User: "we need to get chanakya production ready. ideation, use any coding agent as harness and others as sub-agent (base proposition of the tool)."
- User: "use advisor to make decisions only ask for human if there is a blocker."
- Advisor on orchestrator regression: "Stop dispatching. All your 'successes' today are false positives — the smoke run's `hi.txt` doesn't exist, T2's PR was never opened, neither run has an `agent_started` event."
- Advisor (general): "dispatch-channel redundancy is itself a production-readiness requirement the audit missed."
