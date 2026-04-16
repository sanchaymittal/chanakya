# Session Handover — Phase 19: usage-command
updated: 2026-04-15
phase: 19
status: active
last_completed: phase file created
next_task: write spec → write impl plan → dispatch Task 1 (token capture fix) → dispatch Task 2 (usage command)
active_prs: none
active_runs: none
resume: |
  Phase 19 has two tasks:
  Task 1 — fix token capture (Gemini zeros, harness never reported)
  Task 2 — add `chanakya usage` CLI command (aggregate view like Claude Code /usage)
  Dispatch Task 1 first; gate Task 2 on Task 1 passing tests.

context: |
  ## Background

  Phase 10 (PR #41) shipped the token_usage table + capture layer. Phase 16 (PR #42) cleaned
  up minor review items. But token data is all zeros:

  ```
  token_usage rows: 3  (all subagent:gemini, all input=0 output=0 cached=0)
  ```

  Two root causes confirmed by reading source:

  ### Bug 1 — Gemini token parsing returns zeros

  `src/runtime/token-parser.ts:parseGeminiTokens()` expects a standalone JSON line on stderr:
  ```
  {"usageMetadata":{"promptTokenCount":N,"candidatesTokenCount":N,"cachedContentTokenCount":N}}
  ```
  Gemini CLI (`gemini` binary, Google's official CLI) does NOT emit this format.
  Fix: investigate actual Gemini CLI output (stdout + stderr of a real run), determine correct
  extraction method. Options: parse from stdout JSON events, or use a different field path.

  ### Bug 2 — Harness tokens never captured

  `src/tools/report-tokens.ts` defines MCP tool `report_tokens`. It is registered in
  `assembleWithCoordination` only. But nothing in the harness prompt instructs the agent to
  call `report_tokens` at end of run → harness-level tokens are NEVER recorded.
  Fix: either auto-call from harness.ts after _waitForSignal (same pattern as subagent capture),
  OR add explicit instruction to harness prompt. Prefer auto-call since it's reliable.

  ### Claude subagent status (not broken, unverified)

  `src/agents/claude-agent.ts` passes `--output-format stream-json`. `parseClaudeTokens()`
  scans for `{"type":"result","usage":{...}}` in stdout. No Claude-agent runs exist yet
  to verify — add a unit test with real fixture data if possible.

  ---

  ## Task 1 — Fix token capture

  ### Subtask 1a: Gemini parser fix
  - Run `chanakya run` with a trivial intent and capture raw stderr + stdout
  - Identify where usageMetadata appears in Gemini CLI output
  - Update `parseGeminiTokens` to match actual format
  - Update `tests/unit/token-parser.test.ts` with realistic fixtures
  - Verify token_usage rows show non-zero values after fix

  ### Subtask 1b: Harness auto-capture
  - In `src/runtime/harness.ts`, after `_waitForSignal`, call `report_tokens` logic directly
    (or call `insertTokenUsage` directly with source='harness') using Claude session token
    data if available — OR document that harness tokens require Claude Code to call the
    MCP tool manually.
  - Preferred: auto-insert in harness.ts from Claude stdout if `--output-format stream-json`
    is active, same as subagent Claude capture.
  - If harness runs as Claude Code (not as a subagent), token capture path is different —
    investigate and document.

  Branch: `fix/p19-token-capture`

  ---

  ## Task 2 — `chanakya usage` command

  New CLI command: `chanakya usage [--since <days>] [--json]`

  ### Display format (modeled on Claude Code /usage)

  ```
  Token Usage — All Time (15 completed runs)
  ──────────────────────────────────────────────────────
  Source                Runs     In          Out       Cached
  subagent:gemini        12    1,234,567   432,100   890,000
  subagent:claude-code    2       45,200    12,300    38,000
  harness                 1        8,100     2,400         0
  ──────────────────────────────────────────────────────
  TOTAL                  15    1,287,867   446,800   928,000

  Est. cost: ~$1.24
    gemini-2.5-pro  $1.25/1M in · $10/1M out
    claude-sonnet   $3/1M in    · $15/1M out

  Recent runs (last 10):
    completed 7aa2b138  fix PR #44    2026-04-14   in:45,200  out:12,300  cached:38,000
    completed ae6dac63  review PR #44 2026-04-14   in:43,100  out:11,800  cached:36,200
  ```

  ### Files to create/modify
  - `src/cli/commands/usage.ts` — new command
  - `src/cli/index.ts` — register `usage` command
  - `src/memory/sqlite.ts` — add `getUsageSummary(sinceDate?: string)` query
  - `tests/unit/usage-command.test.ts` — unit tests

  ### Cost table (hardcoded, can be updated)
  ```ts
  const COST_PER_1M: Record<string, { in: number; out: number }> = {
    'subagent:gemini':       { in: 1.25,  out: 10.00 },
    'subagent:claude-code':  { in: 3.00,  out: 15.00 },
    'harness':               { in: 3.00,  out: 15.00 },
  }
  ```

  ### Flags
  - `--since <N>d` — filter to last N days (default: all time)
  - `--json` — output raw JSON for scripting

  Branch: `feat/p19-usage-command`

  ---

  ## Sequencing

  1. Dispatch Task 1 (token capture fix) → merge
  2. Dispatch Task 2 (usage command) → merge
  3. Run `chanakya run` with a real intent, then `chanakya usage` to verify end-to-end

  ## Notes
  - `npm run build` required after any CLI changes (dist/ is not auto-rebuilt)
  - token_usage table has 3 existing rows all with zeros — these are artifacts, acceptable
  - Phase 17 (session-init) and Phase 18 (skills-installable) are both COMPLETE
  - Active phases after 19: none planned yet
