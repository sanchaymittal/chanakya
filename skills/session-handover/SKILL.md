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

If context is above 60%: finish current task, update phase file, exit. Start fresh session — it loads memory + phase file (~200 tokens) vs ~2000+ for a compacted session.

## Active phase file

The active phase file is the one you loaded at session start (e.g., `handover/phase-9-token-tracking.md`). If you are unsure which phase is active, check which phase file you read at session start. There is no root `handover.md` index — phases are discovered by scanning the `handover/` directory.

## Phase file format

File lives at `handover/phase-<N>-<name>.md`. No hard line limit. No code. No history beyond what's needed to resume.

```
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

Additional fields are allowed. The fields above are the minimum required for a session to resume.

## How to update

1. Write the active phase file with current state (overwrite fully — no need to read first)
2. Status lives in the phase file's `status:` frontmatter field — no central index table to update

### Marking a phase complete

When a phase's final PR is merged and there is no next task:
1. Write phase file with `next_task: none — Phase <N> complete` and `status: complete` in frontmatter

## Creating a new phase

When starting work on a new feature with no existing phase file:

1. Scan `handover/` dir to find the highest existing phase number: `ls handover/phase-*.md | sort`
2. New phase number = highest + 1
3. Create `handover/phase-<N>-<name>.md` with this template:

```
# Session Handover — Phase <N>: <name>
updated: <today>
phase: <N>
status: active
last_completed: none — phase just started
next_task: <first task>
active_prs: none  # use bullet list when populated: "- <URL> — <status>"
active_runs: none  # use bullet list when populated: "- <run-id>"
resume: |
  Start from scratch — read docs/superpowers/plans/ for implementation plan if one exists.
context: |
  <initial context>
```

## At session start

Scan `handover/` directory — no central index table:

```bash
ls handover/phase-*.md | sort
```

Parse `phase:` and `status:` frontmatter from each file to build the index. Then:
- If one `active` phase: auto-load it (read its phase file for full context)
- If multiple `active` phases: ask user which phase to work on, load that one
- If no active phases: ask user to create a new phase (name it, auto-increment number)
- If the phase file's filesystem modification time is recent (check with `stat -f %m <file>` on macOS / `stat -c %Y <file>` on Linux and compare to current epoch), warn the user: ⚠ This phase file was modified recently — another session may be active. If unsure, ask the user before proceeding.
- If phases exist but all are `planned` or `blocked`: inform the user of each phase and its status, ask which to work on or whether to start fresh. `planned` = not yet started; `blocked` = stalled, needs user direction.

After loading a phase file, read `memory/project_next_phases.md` for broader project context.

## Fresh session benefit

Compacted session: ~2000 tokens of summary loaded every message.
Fresh session with index + phase file: ~200 tokens.

**10x token reduction per message for the orchestrator session.**

## Integration with chanakya-harness

After every `gh pr merge + git pull`, invoke `/session-handover` to update the phase file. If context > 60%, exit after updating.
