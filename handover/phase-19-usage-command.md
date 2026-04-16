# Session Handover — Phase 19: usage-command
updated: 2026-04-16
phase: 19
status: complete
last_completed: PR #63 merged — chanakya usage command (src/cli/commands/usage.ts)
next_task: none — Phase 19 complete
active_prs: none
active_runs: none
resume: |
  Phase 19 is complete. Move to next phase.

context: |
  ## What was built

  ### PR #62 — feat(adapters): native token adapters for Gemini and Claude
  - src/adapters/gemini-adapter.ts: reads ~/.gemini/tmp/<runId>/chats/session-*.json
    - Sums tokens across all type:gemini messages per file + all session files per runId
    - Direct correlation: chanakya run_id = ~/.gemini/tmp/<runId>/ dirname
    - No glob — fs.readdir + manual filter
  - src/adapters/claude-adapter.ts: reads ~/.claude/projects/<hash>/*.jsonl
    - Hash = abs path with "/" → "-"
    - readline streaming (not full file load)
    - type:"assistant" lines with message.usage
  - src/adapters/index.ts: barrel export
  - Unit tests for both (vi.mock pattern)

  ### PR #63 — feat(usage): chanakya usage command
  - src/cli/commands/usage.ts: new CLI command
    - Flags: --since <N>d, --json
    - Reads both adapters, computes totals + cost estimates
    - Cost: GEMINI {in:$1.25, out:$10.00}/1M; CLAUDE {in:$3.00, out:$15.00, cacheWrite:$3.75, cacheRead:$0.30}/1M
    - JSON output: full structure with totalInput/totalOutput/totalCached/estCostUSD for gemini;
      totalInput/totalOutput/totalCacheCreation/totalCacheRead/estCostUSD for claude
    - Token display: K/M formatting, run ID = first 8 chars
  - src/cli/index.ts: usage command registered
  - tests/unit/usage-command.test.ts: 5 tests (formatting, --since, --json, empty data)

  ## Model tiering established (2026-04-16)
  - gemini-3.1-flash-lite-preview → implementation
  - gemini-3-flash-preview → code review
  - gemini-3.1-pro-preview → complex reasoning / architecture

  ## GEMINI.md corruption (ongoing)
  Every Gemini worktree run overwrites GEMINI.md with mempalace requirements.
  Workaround: dispatch a revert run after every impl run before creating PR.
  Phase 19 needed 2 extra revert dispatches (one per PR branch).
  Permanent fix needed — consider gitignore or .gitattributes merge=ours.

  ## Key architectural decision
  No new DB tables — ToolAdapter pattern reads native tool files at query time.
  GeminiAdapter: ~/.gemini/tmp/<runId>/
  ClaudeAdapter: ~/.claude/projects/<hash>/
