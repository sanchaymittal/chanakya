# Session Handover — Phase 14: session-worktrees
updated: 2026-04-15
phase: 14
status: blocked
last_completed: phase file created
next_task: tracked in issue #40 — non-priority, pick up when ready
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

  Branch naming — PROBLEMS with current convention:
    Current: chanakya/phase11github-hygiene/feat-gh-templates  (non-standard, verbose)
    Auto-created by tooling: chanakya/<uuid>/coordinator        (keep as-is, internal)

  Branch naming — PROPOSED (industry standard, conventional commits style):
    Phase work:              feat/p<N>-<short-desc>    e.g. feat/p13-plugin-discovery
                             fix/p<N>-<short-desc>     e.g. fix/p14-worktree-setup
                             chore/p<N>-<short-desc>   e.g. chore/p14-session-worktrees
    Non-phase work:          feat/<short-desc>         e.g. feat/add-retry-logic
                             fix/<short-desc>          e.g. fix/auth-timeout
    Auto-created (unchanged): chanakya/<run-id>/<task-id>
    Rule: include phase number when work belongs to a phase; omit otherwise
    Rule: no chanakya/ prefix for human branches; reserved for tooling

  handover.md conflicts — PROBLEM:
    Central index table in handover.md is hand-maintained. Every new phase
    = conflict on merge because multiple sessions edit same table.

  handover.md conflicts — PROPOSED FIX:
    Remove the table from handover.md entirely.
    CLAUDE.md session-start reads handover/ dir directly:
      ls handover/phase-*.md → parse frontmatter (phase, status, name) → build index
    handover.md becomes instruction-only (no table) — never conflicts.
    Phase state lives only in individual phase files (already have phase:/status: frontmatter).

  Worktree path convention:
    .worktrees/p<N>-<name>/   e.g. .worktrees/p14-session-worktrees/

  Deliverables:
  1. Branch naming spec + pr-lint.yml update (phase 11 workflow)
     - Enforce: feat/|fix/|chore/|docs/|refactor/ prefix for human branches
     - Allow: chanakya/ prefix passthrough for tooling branches

  2. handover.md refactor — remove table, add dir-scan instructions
     - CLAUDE.md session-start: "scan handover/ dir, parse frontmatter, list phases"
     - No more manual index maintenance

  3. Worktree setup script — scripts/new-session.sh
     - args: phase number, phase name
     - creates .worktrees/p<N>-<name>/ on branch chore/p<N>-<name>-session (or feat/)
     - prints: "cd .worktrees/p<N>-<name> && claude"

  4. CLAUDE.md session start update — step 0: worktree check
     - If pwd == repo root → warn user, show worktree to cd to
     - User restarts Claude from worktree (Claude cannot self-relocate)

  5. session-handover skill update — worktree-aware
     - Push feature branch from worktree, PR to main
     - Handover file commits: push to main directly (not via PR)
     - Worktree cleanup: git worktree remove on phase complete

  6. .gitignore — ensure .worktrees/ is excluded

  Constraints:
  - Claude Code cannot cd mid-session; worktree chosen BEFORE starting session
  - Main checkout: only handover/ commits, stays clean
  - Worktrees share .git object store — no extra clone overhead
  - chanakya/<uuid>/* branches are tooling-internal, naming unchanged
  - Architecture principle: MCP tools = dumb primitives. Domain logic in harness prompt.
