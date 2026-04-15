phase: 24
status: planned
title: Session Recovery (wake)
updated: 2026-04-15

## Goal

Resume a failed/crashed harness from the event log. Maps to Anthropic MA `wake(sessionId)`. Today if Claude Code session dies mid-run, work is lost. With wake, a new session picks up where it left off.

## Anthropic MA mapping

| Anthropic | Chanakya |
|-----------|---------|
| `wake(sessionId)` | `chanakya run resume <runId>` |
| Harness is stateless cattle | Harness reads SQLite events to reconstruct state |
| Event log is durable | JSONL events + SQLite runs/tasks tables |

## Design

On `chanakya run resume <runId>`:
1. Load run state from SQLite (`queued/running/failed` → mark as `resuming`)
2. Read all events from JSONL for the run
3. Identify incomplete tasks (status != `complete`)
4. Re-dispatch incomplete tasks to agent
5. Continue normal dispatch-review-merge loop

## Edge cases

- Agent mid-PR (push happened, PR not created): check remote branch, create PR
- Agent mid-commit (uncommitted changes): dispatch fix run
- Fully complete but harness crashed before `task_complete`: scan for PR URL in events

## CLI

```
chanakya run resume <runId>       # resume from last checkpoint
chanakya run list --status failed # find resumable runs
```

## MCP tool

`resume_run(runId)` — lets harness prompt trigger resume within a session.

## Tasks

1. `chanakya run resume <runId>` CLI command
2. `resume_run` MCP tool
3. Incomplete task detection logic (scan events for task_complete gaps)
4. `chanakya run list --status` filter
5. Tests: simulate crash at various points, verify resume picks up correctly
