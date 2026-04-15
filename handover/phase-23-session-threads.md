phase: 23
status: planned
title: Session Threads (Multi-agent Coordination)
updated: 2026-04-15

## Goal

True multi-agent coordination — coordinator spawns sub-agents as isolated threads within a session. Each thread has its own event log, context, and status. Maps to Anthropic MA `callable_agents` + session threads.

## Anthropic MA mapping

| Anthropic | Chanakya |
|-----------|---------|
| Session primary thread | Run's main event log (today) |
| Session sub-threads | New: per-agent thread within a run |
| `callable_agents` | AgentDefinition.callableAgents |
| `session.thread_created` | New event type in JSONL |
| `session.thread_idle` | Existing task_complete |
| `/sessions/:id/threads` | `chanakya run threads <runId>` |
| Thread-level event stream | `chanakya run stream <runId> --thread <threadId>` |

## Today vs target

Today: parallel dispatch = fire N independent Gemini runs, no shared context.
Target: coordinator run spawns sub-threads, sub-agents can read coordinator's context slice, results fold back into primary thread.

## Key design

- Run gains a `threads` table: `(runId, threadId, agentName, status, parentThreadId)`
- Each thread writes events to JSONL tagged with `threadId`
- `spawn_agent` MCP tool creates a child thread
- `get_thread_events` MCP tool lets coordinator read sub-thread output
- Primary thread = aggregated view (coordinator sees summaries, not full sub-thread transcripts)

## Tasks

1. Add `threads` table to SQLite schema
2. Update `spawn_agent` MCP tool to create thread record
3. Add `get_thread_events(threadId)` MCP tool
4. Update ObserverServer `/status` to include thread list
5. `chanakya run threads <runId>` CLI command
6. Update JSONL events with `threadId` field
