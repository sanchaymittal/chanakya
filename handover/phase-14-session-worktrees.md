# Session Handover — Phase 14: session-worktrees
updated: 2026-04-15
phase: 14
last_completed: phase file created
next_task: brainstorm → spec → plan → dispatch
active_prs: none
active_runs: none
resume: |
  Phase 14: every Claude orchestrator session gets its own git worktree.
  Currently all Claude sessions open in /github/chanakya (main checkout) — branch
  switches in one session affect all others. Goal: session isolation via worktrees +
  structured branch naming convention.
  Steps: brainstorm → write spec → write impl plan → dispatch via chanakya-harness.

context: |
  Goal: Claude orchestrator sessions are isolated from each other via git worktrees.
  Problem today: 3 Claude sessions all on same branch/dir; one session's git ops
  affect the others. Gemini sub-agents already use worktrees (.chanakya/worktrees/).

  Current state:
  - Gemini sub-agents: auto-created worktrees in .chanakya/worktrees/<run-id>/<task-id>/
  - Phase worktrees (manual): .worktrees/phase10-token-tracking on chanakya/phase10/feat-token-tracking
  - Claude sessions: all in /github/chanakya main checkout, no isolation

  Branch naming convention (current, from phase 11):
    chanakya/phase<N><name>/<type>-<desc>
    e.g. chanakya/phase11github-hygiene/feat-add-pr-template

  Proposed branch naming for session worktrees:
    Session branch:  chanakya/phase<N>-<name>/session
    Feature PRs:     chanakya/phase<N>-<name>/<type>-<desc>  (already conventional)
    Worktree path:   .worktrees/phase<N>-<name>/

  Deliverables:
  1. Branch naming spec — formalize session vs feature branch distinction
     - session branch = long-lived, 1 per phase, where orchestrator operates
     - feature branch = short-lived PR branch, cut from session branch
     - naming: chanakya/phase<N>-<name>/session for session, existing convention for PRs

  2. Worktree setup script — scripts/new-phase-session.sh (or similar)
     - args: phase number, phase name
     - creates .worktrees/phase<N>-<name>/ worktree on session branch
     - prints instructions: "cd .worktrees/phase<N>-<name> && claude"

  3. CLAUDE.md session start update — step 0: worktree check
     - If pwd == repo root → warn: not in a phase worktree
     - Show which worktree to cd to for active phase
     - User must cd there and restart (Claude Code can't self-relocate)

  4. session-handover skill update — worktree-aware
     - Handover file updates must go to main (already learned)
     - When in a worktree, use git push then PR from worktree branch
     - Worktree cleanup on phase complete: git worktree remove

  5. .gitignore update — .worktrees/ should be in .gitignore if not already

  Constraints:
  - Claude Code cannot cd mid-session; worktree must be chosen BEFORE starting session
  - Main checkout stays clean: only handover.md commits land here
  - Worktrees share .git object store — no extra clone overhead
  - Architecture principle: MCP tools = dumb primitives. Domain logic in harness prompt.
