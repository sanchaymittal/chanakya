# P40 — Chanakya Hardening Backlog

Captured 2026-05-01 after p39 wave merge (PRs #269–#277). Use this file as the
canonical pending-task list. Each entry should graduate to its own
`docs/tasks/p40-<id>-<slug>.md` brief before dispatch.

## Source-Of-Truth Rule

If a P40 task is being worked on, it MUST have a dedicated brief file in
`docs/tasks/`. The numbered list below is just an index — real scope lives
in the per-task brief.

---

## Carried over from P39 (no brief yet)

| ID    | Title                                                                    | Source                                                              |
|-------|--------------------------------------------------------------------------|---------------------------------------------------------------------|
| M.6   | Worker scope-adherence + out-of-scope file revert                        | `feedback_opencode_oos_file_scope_creep.md`                         |
| M.8   | PR-URL regex too broad (M.1 follow-up)                                   | `feedback_cascade_fix_pr_255_introduced_critical_bugs.md` (partial) |
| M.9   | Idle watchdog default-on for all `_waitForSignal` paths                  | session task list (pre-/clear)                                      |
| M.19  | createPR-fail recovers existing PR URL — IN FLIGHT (PR #278)             | `project_chanakya_p39_audit_closed_2026_05_01.md`                   |
| M.23  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.24  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.25  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.26  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.28  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.29  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |
| M.30  | (label only — scope lost on /clear; rederive from usage)                 | n/a                                                                 |

The M.19/23–30 row entries are placeholders. Their original scope was held
only in a session TaskList that /clear wiped. Do NOT invent scope — let the
next real-usage failure rederive what these need to be, then collapse.

---

## New gaps surfaced 2026-05-01

| ID     | Title                                                                                   | Why                                                                                                                                  |
|--------|-----------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------|
| P40.1  | Wire `task:decision` events (M.7, #272) into the codeburn TUI (M.4, #270) live view     | Events emitted but no consumer; live observability still requires `gh pr view` + tail loops                                          |
| P40.2  | Self-rebase: chanakya rebases its own PRs when sibling PRs merge into main              | #277 conflicted on M.5+M.7 merges; needed an external Sonnet+worktree Agent dispatch to resolve                                      |
| P40.3  | Orchestrator-pwd guard: detect detached HEAD / wrong branch before any `gh` or `git` op | `gh pr merge` failed with "could not determine current branch" mid-wave (per `feedback_gh_pr_merge_detached_head.md`)                |
| P40.4  | Bg-process cleanup hook on session-end / `/clear`                                       | A monitor Python tail + a finished `chanakya run` lingered after prior session's `/clear`; orphans reparented to init, invisible    |
| P40.5  | Optional auto-merge gate after reviewer-approval: chanakya merges its own clean PRs     | User merged 9 PRs by hand this session; opt-in flag could remove that step (still per `feedback_per_pr_review_then_user_merge.md`)   |
| P40.6  | Promote monitoring to first-class `chanakya monitor` subcommand                         | Hand-rolled Python jsonl tail (`monitor v3`) is brittle, not bundled, not visible after `/clear`                                     |
| P40.7  | Treat empty-summary `task_complete("")` as failure end-to-end                           | Per `feedback_empty_agent_summary_is_failure_not_success.md` — currently advisory only; should fail run.state                        |
| P40.8  | Wave-merge ordering: test-only PRs LAST                                                 | Per `feedback_test_only_pr_merge_last_in_wave.md` (today's #277 lesson); could be enforced by a `chanakya merge-wave` helper         |

---

## Workflow

1. Pick an entry from the new-gaps table.
2. Write `docs/tasks/p40-<id>-<slug>.md` with concrete files, verification commands, git steps.
3. Dispatch via Agent (Sonnet+worktree) or `chanakya run --agent claude-code` per fallback ladder (`feedback_dispatch_fallback_ladder.md`).
4. Reviewer subagent on each PR (per `feedback_per_pr_review_then_user_merge.md`). User merges.
5. After each merge, append a one-liner under "Done" below and remove the entry from the open table.

## Done

(Empty — populate as P40 entries land.)
