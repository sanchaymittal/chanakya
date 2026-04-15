# Session Handover — Phase 21: phase20-fixes
updated: 2026-04-15
phase: 21
status: active
last_completed: Code review of Phase 20 work (3 parallel reviewers) — findings documented
next_task: Fix Phase 20 code review findings (items 1-4 critical, ship as one PR)
active_prs: none
active_runs: none
resume: |
  Fix Phase 20 code review findings. Branch: fix/p21-phase20-review-fixes
  Items 1-4 = critical/important, ship together.
  Items 5-7 = follow-up PR. Items 8-10 = defer.

## Phase 20 Code Review (2026-04-15)

3 parallel `superpowers:code-reviewer` agents reviewed base=6634355 head=4181e4d.

### Fix immediately (ship as one PR)

1. **Remove `harness.ts:78-80`** — harness auto-capture double-writes token data.
   - Claude runs: double-counted (same tokens inserted twice in `token_usage`)
   - Gemini runs: zero-row inserted (Claude parser on Gemini output = always zero)
   - Conflicts with existing `report_tokens` MCP tool (correct mechanism)
   - Also remove/update `harness-token-capture.test.ts:113` (encodes broken zero-row behavior)

2. **Wire `selectAgent` to read `AGENT_CATALOG`** — current impl is hardcoded `if` branches; catalog types are dead data at runtime. Adding a catalog entry without a matching `if` = silently ignored.

3. **Remove or justify auto-fallback** — `selectAgent` with `type='auto'` silently falls through to claude-code. Spec explicitly bans silent fallback: "errors surface to user, user decides."

4. **Add `model?: string` to `spawn_agent` MCP tool schema** and thread through `_spawnAgent → _runOneTask` in `chanakaya-stdio-server.ts`. The model bug fix landed in internal plumbing but the MCP interface never exposes it (model always `undefined` from MCP path).

### Fix soon

5. Add `selectAgent` tests — async function with zero coverage (auto-path, unknown agent, model propagation)
6. Add model validation warn to agent constructors (`gemini-agent.ts:13`, `claude-agent.ts:14`)
7. Guard cross-agent model ID leak in auto-path (gemini model string → ClaudeAgent)

### Minor (defer)

8. Remove stale comment `// New method for spawn_improvement_run` at `chanakaya-stdio-server.ts:206`
9. Propagate model to child DAG tasks (`run-coordinator.ts:216`: `_spawnTask(t, 'auto')`)
10. Verify `gemini models list` CLI syntax in `skills/spawn-agent.md:27`

