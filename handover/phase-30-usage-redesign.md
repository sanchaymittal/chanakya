# Session Handover — Phase 30: usage-redesign
updated: 2026-04-16
phase: 30
status: active
last_completed: none — phase just started
next_task: dispatch usage command redesign (3 changes: run grouping, Claude model, cost clarity)
active_prs: none
active_runs: none
resume: |
  1. Write prompt to /tmp/p30-usage-redesign.txt with the 3 changes below
  2. Dispatch: node dist/cli/index.js run "$(cat /tmp/p30-usage-redesign.txt)" --agent gemini --model gemini-3.1-flash-lite-preview
  3. After PR: revert GEMINI.md (always gets corrupted), then dispatch reviewer at gemini-3-flash-preview
  4. Merge and verify: node dist/cli/index.js usage --since 7d

context: |
  ## Why this phase

  `chanakya usage` output (Phase 19) is flat lists of Gemini runs + Claude sessions.
  User wants: group by chanakya run (harness + subagent paired), show Claude model, clearer cost.

  ## Change 1: Group by chanakya run

  Current output: two separate flat lists (Gemini runs, Claude sessions).
  Target output:
  ```
  chanakya run 5aba215a  2026-04-16  feat/p19-adapters
    harness   claude-sonnet-4-6          in:50K  out:8K  cache_r:5M    $1.82
    subagent  gemini-3.1-flash-lite      in:1.2M out:8K  cached:1.1M   $1.58
    TOTAL $3.40

  chanakya run 081cd33e  2026-04-16
    harness   claude-sonnet-4-6          in:40K  out:6K  cache_r:4M    $1.50
    subagent  gemini-3-flash-preview     in:257K out:1K  cached:209K   $0.34
    TOTAL $1.84
  ```

  ### How to correlate

  The chanakya DB (src/db/sqlite.ts, table: runs) has:
  - id (= gemini run_id, direct match to ~/.gemini/tmp/<id>/)
  - started_at, completed_at (for time-window Claude session lookup)

  Query pattern:
  1. SELECT id, started_at, completed_at FROM runs ORDER BY started_at DESC
  2. For each run: readGeminiRunTokens(run.id) → gemini tokens (direct)
  3. For each run: listClaudeSessions(projectRoot, run.started_at, run.completed_at) → time-window match

  ClaudeAdapter needs a NEW overload: listClaudeSessions(projectRoot, from: Date, to: Date)
  (current signature only has optional `since` filter, not a time window)

  Runs with no matching data on either side: show as "harness only" or "subagent only".

  ### DB access in usage.ts

  usage.ts should import getDb() from src/db/sqlite.ts (same pattern as other commands).
  Run the query: `SELECT id, started_at, completed_at FROM runs ORDER BY started_at DESC LIMIT 100`
  For --since flag: add WHERE started_at >= ? filter.

  ## Change 2: Claude model extraction

  ClaudeSessionTokens interface needs new field: models: string[] (all distinct models seen)
  Claude JSONL assistant lines have: message.model = "claude-sonnet-4-6" etc.
  Extract from each assistant entry with usage. Deduplicate. Add to ClaudeSessionTokens.

  ## Change 3: Cost display clarity

  Show cost breakdown inline, not just estimate:
  ```
  harness  claude-sonnet-4-6  in:50K($0.15) out:8K($0.12) cache_r:5M($1.50) cache_w:200K($0.75)  = $2.52
  ```
  Or keep compact and add a footnote line:
  ```
  Est. cost formula: claude in:$3/1M out:$15/1M cache_write:$3.75/1M cache_read:$0.30/1M
                     gemini in:$1.25/1M out:$10/1M
  ```

  ## Files to change

  - src/adapters/claude-adapter.ts:
    - ClaudeSessionTokens add models: string[]
    - listClaudeSessions new overload: (projectRoot, from: Date, to: Date)
    - extract message.model from JSONL

  - src/cli/commands/usage.ts:
    - import getDb from src/db/sqlite.ts
    - query runs table for chanakya run IDs + timestamps
    - call GeminiAdapter + ClaudeAdapter per run
    - render grouped output
    - --json output structure changes: array of {runId, date, harness, subagent, totalCost}

  - tests/unit/claude-adapter.test.ts: update for new model field + time-window overload
  - tests/unit/usage-command.test.ts: update for new grouped output structure

  Branch: feat/p30-usage-redesign

  ## Known issue: GEMINI.md corruption
  Every Gemini impl run overwrites GEMINI.md with mempalace requirements.
  Always dispatch a revert run immediately after impl: git checkout main -- GEMINI.md
