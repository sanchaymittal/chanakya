# Phase-Based Multi-Harness Session Isolation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single shared `handover.md` with a phase-indexed system so multiple orchestrator sessions can run on different features simultaneously without state conflicts.

**Architecture:** `handover.md` becomes a read-only index of phases. Each phase gets `handover/phase-<N>-<name>.md` for its session state. CLAUDE.md guides the session-start phase picker. The `session-handover` skill writes to the active phase file and updates the root index.

**Tech Stack:** Markdown files only — no TypeScript changes. Files: `handover.md`, `handover/` directory, `CLAUDE.md`, `.claude/skills/session-handover/SKILL.md`.

---

### Task 1: Migrate Phase 8 state and create `handover/` directory

**Files:**
- Create: `handover/phase-8-spawn-improvement-run.md`
- Modify: `handover.md`

The current `handover.md` holds Phase 8 state. Move it into the new per-phase file, then rewrite `handover.md` as a pure index.

- [ ] **Step 1: Create the feature branch**

```bash
git checkout -b chanakya/feature/phase-based-multi-harness
```

- [ ] **Step 2: Create the handover directory**

```bash
mkdir -p handover
```

- [ ] **Step 2: Copy current `handover.md` content into the phase file**

Read current `handover.md`. Write its full content to `handover/phase-8-spawn-improvement-run.md` unchanged — it is the Phase 8 session state record.

The file at `handover/phase-8-spawn-improvement-run.md` should contain:

```markdown
# Session Handover
updated: 2026-04-15
phase: 8
last_completed: 3 parallel Claude sub-agent code review of PR #20 — 6 issues found, 2 parallel fix agents dispatched
next_task: Wait for fix agents to complete, review each PR, merge both into PR #20 branch, then merge PR #20 to main
active_prs:
  - https://github.com/sanchaymittal/chanakya/pull/20 — base PR (awaiting fix PRs to merge in)
  - chanakya/phase8/fix-impl-review-issues — Agent A (impl fixes 1-4): model forwarding, Promise.all, zod import
  - chanakya/phase8/fix-test-review-issues — Agent B (test fixes 5-6): rewrite test 3, invalid-runId test
active_runs:
  - Agent A: background task b6vgjl4iy (impl fixes)
  - Agent B: background task bbcethrhf (test fixes)
resume: |
  1. Check if agents completed: gh pr list
  2. If PRs exist for fix-impl-review-issues and fix-test-review-issues:
     - Dispatch chanakya reviewer for each PR
     - If approved: gh pr merge --merge (A first, then B) targeting chanakya/phase8/task-2-fix-implementation
  3. Once both merged into PR #20 branch: gh pr merge 20 --merge && git pull
  4. Then call spawn_improvement_run via chanakya MCP to test end-to-end
context: |
  Code review found 6 issues in spawn_improvement_run (PR #20):
  Fixes 1-4 (impl file): forward model param, replace allSettled→Promise.all, normalize 'failure' strings, drop zod import
  Fixes 5-6 (test file): rewrite test 3 away from RunCoordinator mock, add invalid-runId test
  Split by file = clean parallel dispatch, no merge conflicts
```

- [ ] **Step 3: Rewrite `handover.md` as the root index**

Write `handover.md` with this exact content:

```markdown
# Harness Sessions

> Read the active phase file for full session state. Do NOT store session state here.

| Phase | Name | Status | File |
|-------|------|--------|------|
| 8 | spawn-improvement-run | complete | handover/phase-8-spawn-improvement-run.md |
```

Status values: `planned` | `active` | `complete` | `blocked`

- [ ] **Step 4: Verify files look correct**

```bash
cat handover.md
cat handover/phase-8-spawn-improvement-run.md | head -5
ls handover/
```

Expected:
- `handover.md` contains the index table, no session state
- `handover/phase-8-spawn-improvement-run.md` contains full Phase 8 state
- `ls handover/` shows one file

- [ ] **Step 5: Commit**

```bash
git add handover.md handover/phase-8-spawn-improvement-run.md
git commit -m "feat(handover): migrate to phase-indexed structure — Phase 8 state preserved"
```

---

### Task 2: Update the `session-handover` skill

**Files:**
- Modify: `.claude/skills/session-handover/SKILL.md`

Rewrite the skill to (a) write session state to the active phase file, (b) update the root index, and (c) handle new phase creation on first invocation of a new phase.

- [ ] **Step 1: Rewrite `.claude/skills/session-handover/SKILL.md`**

Write this exact content:

```markdown
---
name: session-handover
description: Update the active phase's handover file with current session state and optionally exit for a fresh session
trigger: /session-handover
---

# Session Handover

Keep sessions lean. Update the active phase file at every task boundary (PR merged). Start fresh sessions instead of compacting.

## When to invoke

- After every PR merge
- When `/usage` shows context > 60%
- Before intentionally exiting a session
- Stop hook fires (automatic reminder)

## The Rule

**After each PR merge → update active phase file → consider exiting.**

If context is above 60%: finish current task, update phase file, exit. Start fresh session — it loads memory + handover.md index (~200 tokens) vs ~2000+ for a compacted session.

## Active phase file

The active phase file is the one you loaded at session start (e.g., `handover/phase-9-token-tracking.md`). If you are unsure which phase is active, check which phase file you read at session start. Never write session state to the root `handover.md` — that is the index only.

## Phase file format

File lives at `handover/phase-<N>-<name>.md`. No hard line limit. No code. No history beyond what's needed to resume.

```markdown
# Session Handover — Phase <N>: <name>
updated: <YYYY-MM-DD>
phase: <N>
last_completed: <description of most recent completed task/PR>
next_task: <what to do next, specific enough to resume cold>
active_prs:
  - <PR URL> — <status>
active_runs:
  - <run ID or "none">
resume: |
  <numbered steps for next session to pick up exactly where this left off>
context: |
  <decisions, blockers, background — only what a new session needs>
```

## How to update

1. Write the active phase file with current state (overwrite fully — no need to read first)
2. Update root `handover.md` index: set the phase's Status to `active` (or `complete` if phase is done)

### Updating root index

Read `handover.md`. Find the row for the active phase. Update its Status column:
- Ongoing work: `active`
- Phase fully merged and closed: `complete`

Then write `handover.md` back.

### Marking a phase complete

When a phase's final PR is merged and there is no next task:
1. Write phase file with `next_task: none — Phase <N> complete`
2. Update root `handover.md` index: set Status to `complete`

## Creating a new phase

When starting work on a new feature with no existing phase file:

1. Read `handover.md` to find the highest existing phase number
2. New phase number = highest + 1
3. Create `handover/phase-<N>-<name>.md` with this template:

```markdown
# Session Handover — Phase <N>: <name>
updated: <today>
phase: <N>
last_completed: none — phase just started
next_task: <first task>
active_prs: none
active_runs: none
resume: |
  Start from scratch — read docs/superpowers/plans/ for implementation plan if one exists.
context: |
  <initial context>
```

4. Add a row to `handover.md` index:
```
| <N> | <name> | active | handover/phase-<N>-<name>.md |
```

## At session start

Read `handover.md` index FIRST. Then:
- If one `active` phase: auto-load it (read its phase file for full context)
- If multiple `active` phases: ask user which phase to work on, load that one
- If no active phases: ask user to create a new phase (name it, auto-increment number)
- If chosen phase file `updated` timestamp < 10 minutes ago: print a warning that another session may be active on this phase

After loading a phase file, read `memory/project_next_phases.md` for broader project context.

## Fresh session benefit

Compacted session: ~2000 tokens of summary loaded every message.
Fresh session with index + phase file: ~200 tokens.

**10x token reduction per message for the orchestrator session.**

## Integration with chanakya-harness

After every `gh pr merge + git pull`, invoke `/session-handover` to update the phase file. If context > 60%, exit after updating.
```

- [ ] **Step 2: Verify the file was written**

```bash
head -10 .claude/skills/session-handover/SKILL.md
```

Expected: frontmatter with `name: session-handover` and updated description.

- [ ] **Step 3: Commit**

```bash
git add .claude/skills/session-handover/SKILL.md
git commit -m "feat(session-handover): rewrite skill for phase-based isolation"
```

---

### Task 3: Update CLAUDE.md session start instructions

**Files:**
- Modify: `CLAUDE.md`

Replace the simple "read handover.md" instruction with the phase picker flow.

- [ ] **Step 1: Replace the `## Session start` section in `CLAUDE.md`**

Find this section:

```markdown
## Session start

Read `handover.md` FIRST if it exists — tells you exactly where to resume (current task, active PRs, next action). Then read memory files for full context.
```

Replace with:

```markdown
## Session start

Read `handover.md` FIRST — it is the phase index. Then:

1. List all phases from the index table
2. If one `active` phase → auto-load its phase file (e.g., `handover/phase-9-token-tracking.md`)
3. If multiple `active` phases → ask user which phase to work on, load that phase file
4. If no active phases → ask user for new phase name, auto-increment phase number, create phase file, add to index
5. If selected phase file `updated` was < 10 minutes ago → warn: "⚠ Phase N was updated recently — another session may be active on this phase."

After loading the phase file, read memory files for full context.
```

- [ ] **Step 2: Verify the change**

```bash
grep -A 12 "## Session start" CLAUDE.md
```

Expected: new multi-step phase picker instructions visible.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "feat(claude): update session start for phase-based handover"
```

---

### Task 4: Smoke-test the full flow

No code execution needed — verify files are consistent and the flow makes sense.

- [ ] **Step 1: Check index consistency**

```bash
cat handover.md
```

Expected: index table with Phase 8 as `complete`, pointing to `handover/phase-8-spawn-improvement-run.md`.

- [ ] **Step 2: Check phase file exists and is readable**

```bash
cat handover/phase-8-spawn-improvement-run.md
```

Expected: full Phase 8 session state (phase number, last_completed, resume block, etc.).

- [ ] **Step 3: Simulate a new phase creation**

Create a test phase file to verify the format and index update works:

```bash
cat > handover/phase-9-test.md << 'EOF'
# Session Handover — Phase 9: test
updated: 2026-04-15
phase: 9
last_completed: none — phase just started
next_task: test task
active_prs: none
active_runs: none
resume: |
  This is a test phase file. Delete it.
context: |
  Created to verify phase file format works.
EOF
```

- [ ] **Step 4: Add test phase to index, verify, then remove**

Temporarily add to `handover.md`:
```
| 9 | test | active | handover/phase-9-test.md |
```

```bash
cat handover.md
```

Expected: two rows in table, Phase 9 shows as `active`.

Then remove the test phase:
```bash
# Remove test row from handover.md (edit back to Phase 8 only)
rm handover/phase-9-test.md
```

Rewrite `handover.md` back to Phase 8 only.

- [ ] **Step 5: Final commit and PR**

```bash
git add handover.md
git commit -m "chore: remove test phase from handover index"

git push -u origin chanakya/feature/phase-based-multi-harness
gh pr create \
  --title "feat: phase-based multi-harness session isolation" \
  --body "$(cat <<'EOF'
## Summary
- handover.md is now a phase index (no session state)
- Per-phase state lives in handover/phase-<N>-<name>.md
- Session start flow: pick active phase or create new
- session-handover skill updated to write to phase files
- CLAUDE.md session start updated with phase picker instructions
- Phase 8 state migrated to handover/phase-8-spawn-improvement-run.md

## Test plan
- [ ] handover.md shows index table only
- [ ] handover/phase-8-spawn-improvement-run.md has full Phase 8 state
- [ ] New Claude Code session reads index and selects/creates phase
- [ ] /session-handover writes to phase file, updates index
EOF
)"
```
