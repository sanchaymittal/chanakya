# Session Handover — Phase 31: usage events-source
updated: 2026-04-16
phase: 31
status: active
last_completed: implementer dispatched (2026-04-16 19:45 UTC+5:30)
next_task: poll run → review PR → merge
active_prs: none (in progress)
active_runs:
  orchestrator: f0222132-aa50-426f-8628-1731280b3aaa
  coordinator: f964d444-aec1-4aa2-a41b-e049f12c8bd4
  agent: gemini (GEMINI_CLI_HOME=~/.gemini-account2, sristimittal2007@gmail.com)
resume: |
  1. Poll coordinator run:
     cat .chanakya/events/f964d444-aec1-4aa2-a41b-e049f12c8bd4.jsonl | tail -5
  2. Check for task_complete → get PR URL
  3. If partial/no task_complete → check gh pr list for feat/p31-usage-events-source
  4. Review → merge → done
context: |
  ## Problem

  `chanakya usage` groups output by runs from SQLite DB. DB only has 2 entries.
  `.chanakya/events/` has JSONL files for every run ever executed (~300 runs).
  Historical token data is invisible because DB is sparse.

  ## Root cause

  DB is not the authoritative run store — filesystem events are.
  Each run writes `.chanakya/events/<runId>.jsonl` with all events.
  DB was supposed to mirror this but clearly doesn't (resets, path changes, etc.).

  ## Solution: Option A — scan `.chanakya/events/` as run source

  Make `chanakya usage` derive run list from events JSONL files, not DB.
  DB becomes optional cache, not source of truth for usage.

  ## What to implement

  ### New function: `listRunsFromEvents(dataDir: string): RunSummary[]`

  Location: new file `src/db/events-reader.ts` (or add to sqlite.ts)

  Logic:
  1. Glob `.chanakya/events/*.jsonl`
  2. For each file, stream lines and parse JSON
  3. Extract from events:
     - `run_started` → runId, prompt, createdAt
     - `agent_started` → mark as coordinator (has real LLM work)
     - `task_complete` → mark as completed, extract result
     - `run_completed` → final status
  4. Return array of RunSummary objects sorted by createdAt desc

  ### Update `chanakya usage` command

  File: `src/cli/commands/usage.ts`

  Change run source from `listRuns()` (DB) to `listRunsFromEvents(dataDir)`.
  Keep Gemini + Claude token correlation logic unchanged.
  Group by coordinator run ID (runs with `agent_started` events) — same grouping logic as before.

  ### Pair orchestrator + coordinator

  From Phase 30: each `chanakya run` creates TWO runs:
  - Orchestrator: no `agent_started` event
  - Coordinator: has `agent_started` event, runId matches `~/.gemini/tmp/<runId>/`

  For display: group coordinator run with its orchestrator (correlate by timestamp proximity).
  If no orchestrator pair found, show coordinator alone.

  ## Key file paths
  - Current usage cmd: `src/cli/commands/usage.ts`
  - DB layer: `src/db/sqlite.ts`
  - Events dir at runtime: `<cwd>/.chanakya/events/` (or configurable via dataDir)
  - Gemini tokens: `~/.gemini/tmp/<runId>/chats/session-*.json`
  - Claude tokens: `~/.claude/projects/<hash>/*.jsonl`

  ## Tests
  - Unit test: `listRunsFromEvents` with fixture JSONL files covering:
    - coordinator run (has agent_started)
    - orchestrator run (no agent_started)
    - incomplete run (no run_completed)
    - empty events file
  - Integration: `chanakya usage` output includes runs from events dir, not just DB

  ## Phase 30 context (keep working)
  Phase 30 shipped grouping by run + TOTAL line + cost footnote. Keep all that.
  Only change: run list source = events files, not DB.
