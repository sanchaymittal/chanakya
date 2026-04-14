# Phase-Based Multi-Harness Session Isolation

**Date:** 2026-04-15
**Status:** Approved

## Problem

`handover.md` is a single shared file. When multiple Claude Code orchestrator sessions run simultaneously (e.g., one working on token tracking, another on a bug fix), they overwrite each other's session state. There is no way to confirm or isolate concurrent harness work.

## Goal

Allow multiple harness sessions to run in parallel — each working on a distinct phase — without conflicting on session state. Session start flow should let the user pick which phase to resume or create a new one.

## Design

### File Structure

```
handover.md                              # Root index (phases + status)
handover/
  phase-8-spawn-improvement-run.md      # Migrated existing content
  phase-9-token-tracking.md             # Active phase
  phase-10-multi-harness.md             # Another active phase
```

### `handover.md` — Root Index

Becomes a pure index. No session state stored here. Format:

```markdown
# Harness Sessions

| Phase | Name | Status | File |
|-------|------|--------|------|
| 8 | spawn-improvement-run | complete | handover/phase-8-spawn-improvement-run.md |
| 9 | token-tracking | active | handover/phase-9-token-tracking.md |
| 10 | multi-harness | active | handover/phase-10-multi-harness.md |
```

Status values: `planned` | `active` | `complete` | `blocked`

### Per-Phase Files — `handover/phase-<N>-<name>.md`

Same structure as the current `handover.md` session state:
- `updated`, `phase`, `last_completed`, `next_task`
- `active_prs`, `active_runs`
- `resume` block (step-by-step instructions for next session)
- `context` block (decisions, background)

### Session Start Flow

CLAUDE.md `## Session start` section updated to:

1. Read `handover.md` index
2. Display active/planned phases in a table
3. Prompt user: pick a phase number to resume, or `new` to create one
4. If `new`: auto-increment N from highest existing, ask for short name → create `handover/phase-<N>-<name>.md`
5. If existing: load that phase file and resume

If only one active phase exists, auto-select it (no prompt needed).

### Concurrent Session Warning

When loading a phase file, check `updated` timestamp + git stash/branch state. If another session appears active on the same phase (file updated within last 10 minutes), print a warning:

```
⚠ Phase 9 was updated 3 minutes ago — another session may be active on this phase.
```

Does not block — just warns.

### `session-handover` Skill

Updated to:
- Know which phase file is active (stored as session context on first load)
- Write session state to `handover/phase-<N>-<name>.md` (not root `handover.md`)
- Update root `handover.md` index: set status to `active` on resume, `complete` on final merge
- Migrate: existing `handover.md` content → `handover/phase-8-spawn-improvement-run.md`

### Stop Hook

No change to hook trigger. The skill invoked by the hook writes to the phase file instead of root.

## Migration

On first run of the new flow:
1. Move current `handover.md` content → `handover/phase-8-spawn-improvement-run.md`
2. Rewrite `handover.md` as index with Phase 8 as `complete`

## What Does NOT Change

- `.chanakya/events/`, `.chanakya/db/` — unaffected (already per-runId)
- `Harness` class in code — already stateless, no changes needed
- graphify, mempalace — unaffected
- Git worktrees, sandboxes — unaffected

## Testing

- Create two phase files manually, verify session start prompts correctly
- Verify session-handover writes to correct phase file
- Verify root index updates on complete
- Verify concurrent warning triggers when timestamp is recent

## Out of Scope

- Locking (one session per phase is enforced by convention + warning, not hard lock)
- Phase deletion UI (manual file removal for now)
- Web UI for phase management
