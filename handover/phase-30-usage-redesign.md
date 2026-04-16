# Session Handover — Phase 30: usage-redesign
updated: 2026-04-16
phase: 30
status: complete
last_completed: PR #66 merged — feat(usage): group by run, show Claude model, add cost footnote
next_task: none — Phase 30 complete
active_prs: none
active_runs: none
resume: |
  Phase 30 complete. No resume needed.

context: |
  ## What shipped

  `chanakya usage` output redesigned (3 changes):
  1. Group by chanakya run: listRuns() → readGeminiRunTokens(run.id) + listClaudeSessions(projectRoot, from, to)
  2. Claude model extraction: models:string[] added to ClaudeSessionTokens, extracted from message.model in JSONL
  3. Cost footnote: both claude + gemini rates shown

  ## Other PRs merged this session
  - PR #64: fix(bootstrap) — bootstrap-content.ts was writing mempalace hard-requirements to GEMINI.md in
    every worktree, blocking all agent runs. Fixed to write standard project content.
  - PR #65: fix(catalog) — gemini-2.x model names → canonical 3.x names (catalog.ts + tests)

  ## Key lessons
  - RunRow uses created_at/updated_at (NOT started_at/completed_at)
  - getDb() NOT exported from sqlite.ts — use listRuns() instead
  - Gemini quota: all 3.x flash/lite models exhausted 2026-04-16; only pro-preview still works
  - Disk I/O errors = stale chanakya process holding SQLite lock — kill before redispatch
  - SUBAGENT-STOP tag breaks Gemini CLI — don't add to skills loaded by Gemini
