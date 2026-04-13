---
name: session-handover
description: Update handover.md with current session state and optionally exit for a fresh session
trigger: /session-handover
---

# Session Handover

Keep sessions lean. Update handover.md at every task boundary (PR merged). Start fresh sessions instead of compacting.

## When to invoke

- After every PR merge
- When `/usage` shows context > 60%
- Before intentionally exiting a session
- Stop hook fires (automatic reminder)

## The Rule

**After each PR merge → update handover.md → consider exiting.**

If context is above 60%: finish current task, update handover.md, exit. Start fresh session — it loads memory + handover.md and costs ~200 tokens vs ~2000+ for a compacted session.

## handover.md format

File lives at `handover.md` in repo root. Max 10 lines. No code. No history.

```markdown
# Session Handover
updated: <YYYY-MM-DD>
phase: <N>
last_completed: Task <N> — <slug> (PR #<n>, merged <date>)
next_task: Task <N> — <description> OR none — <phase> complete
active_prs: <PR URLs or "none">
active_runs: <run IDs or "none">
resume: <one sentence: what to do next, which memory file to read>
```

## How to update

Write the file directly. Do NOT read it first — just overwrite with current state:

```
updated: today's date
phase: current phase number
last_completed: most recently merged PR + task name
next_task: next task to implement, or "none — Phase N complete"
active_prs: any open PRs (URL + status), or "none"
active_runs: any background chanakya runs in flight (run ID), or "none"
resume: one sentence telling next session what to do and which memory to read
```

## At session start

If `handover.md` exists, read it FIRST before memory files. It tells you exactly where to resume. Then read `memory/project_next_phases.md` for full context.

## Fresh session benefit

Compacted session: ~2000 tokens of summary loaded every message.
Fresh session with handover.md: ~200 tokens (handover + MEMORY.md index).

**10x token reduction per message for the orchestrator session.**

## Integration with chanakya-harness

After every `gh pr merge + git pull`, invoke `/session-handover` to update the file. If context > 60%, exit after updating.
