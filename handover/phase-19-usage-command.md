# Session Handover — Phase 19: usage-command
updated: 2026-04-16
phase: 19
status: active
last_completed: PR #59 merged — clean harness flow, Gemini token limitation documented
next_task: dispatch adapters (GeminiAdapter + ClaudeAdapter) with early-commit instruction, then usage command
active_prs: none
active_runs: none
resume: |
  1. Dispatch adapters prompt from /tmp/p19-adapters-v2.txt (already written, includes early-commit instruction)
     OR re-write from context below and dispatch fresh.
  2. After PR merges: dispatch usage command (src/cli/commands/usage.ts)
  3. Verify end-to-end: run `chanakya run "..."` then `chanakya usage`

context: |
  ## Key architectural decisions (this session)

  ### No new DB tables
  User: "Don't create a separate DB. Smart management of data."
  ToolAdapter pattern — read each tool's native files at query time.

  ### GeminiAdapter — REAL token data found
  `~/.gemini/tmp/<runId>/chats/session-*.json` stores per-message token counts.

  Each type:gemini message has:
  ```json
  { "model": "gemini-2.5-flash", "tokens": { "input": 17701, "output": 7, "cached": 17082, "thoughts": 236, "tool": 0, "total": 17944 } }
  ```
  Sum across ALL type:gemini messages = run total.
  Multiple session-*.json files per runId dir — sum all.

  Correlation: DIRECT — ~/.gemini/tmp/<runId>/ dir name = chanakya run_id = worktree ID.
  No time-window estimation needed.

  Session JSON top-level: { sessionId, startTime, lastUpdated, messages, kind }

  ### ClaudeAdapter
  `~/.claude/projects/<hash>/*.jsonl` — one file per conversation.
  Find lines: type === "assistant" AND message.usage exists.
  Fields: input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens.
  Hash = abs path with '/' → '-' (e.g. -Users-sanchaymittal-github-chanakya).
  Correlation: time-window query by run [started_at, completed_at].

  ### ccusage reference
  https://github.com/ryoppippi/ccusage reads same Claude files.
  Use as reference — no dependency needed.

  ## Files to implement

  ### Part A — Adapters (dispatch first)
  - src/adapters/gemini-adapter.ts
  - src/adapters/claude-adapter.ts
  - src/adapters/index.ts
  - tests/unit/gemini-adapter.test.ts
  - tests/unit/claude-adapter.test.ts
  Branch: feat/p19-adapters

  Key: NO glob package. Use fs.readdir + manual filtering only (no new deps).

  ### Part B — Usage command (dispatch after Part A merges)
  - src/cli/commands/usage.ts
  - register in src/cli/index.ts (follow pattern of run/status/tokens commands)
  - tests/unit/usage-command.test.ts
  Branch: feat/p19-usage-command

  Output format:
  ```
  Token Usage — All Time
  ══════════════════════════════════════════

  GEMINI AGENT RUNS (15 runs)
    Run 010a6f03  2026-04-13  gemini-2.5-flash  in:1.6M  out:17K  cached:1.4M  thoughts:29K
    ...
    TOTAL GEMINI   in:12.3M  out:234K  cached:10.1M
    Est. cost: $15.37 (gemini-2.5-flash: $1.25/1M in · $10/1M out)

  CLAUDE ORCHESTRATOR SESSIONS (8 sessions)
    Session 12aca9e7  2026-04-15  in:45K  out:12K  cache_create:890K  cache_read:1.2M
    ...
    TOTAL CLAUDE   in:234K  out:89K
    Est. cost: $6.99 (claude-sonnet: $3/1M in · $15/1M out · $3.75/1M cache_write · $0.30/1M cache_read)
  ```

  Flags: --since <N>d, --json

  Cost table (hardcoded):
  ```ts
  const GEMINI_COST = { in: 1.25, out: 10.00 };
  const CLAUDE_COST = { in: 3.00, out: 15.00, cacheWrite: 3.75, cacheRead: 0.30 };
  ```

  ## CRITICAL dispatch lesson
  Gemini writes to worktree. Worktree cleaned on partial run = work lost.
  ALWAYS include in prompt:
  "After npm run build passes, IMMEDIATELY: git checkout -b feat/<branch> && git add -A && git commit -m 'WIP' && git push origin feat/<branch>"

  ## Previous dispatch failures
  - Run 2c98b334: wrote 2 files (src/agents/ wrong path), exited — no worktree
  - Run 6b1fa480: wrote all files, ran tests (3/4 gemini pass, 0/2 claude pass), exited before commit

  ## Gemini available models (2026-04-16)
  gemini-3.1-pro-preview, gemini-3-flash-preview, gemini-3.1-flash-lite-preview,
  gemini-2.5-pro (37% used), gemini-2.5-flash (73% used), gemini-2.5-flash-lite (5% used)
  Use gemini-2.5-pro for dispatch (37% headroom).

  ## Phase 29 (next after Phase 19)
  Quota-aware model fallback: partial+0 events+<10s = quota exhausted → retry next model.
  Fallback chain: [gemini-2.5-pro, gemini-3-flash-preview, gemini-2.5-flash-lite]
  --model auto = default, triggers chain.
