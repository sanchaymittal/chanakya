# Fix M.1 + M.2 + M.3 — Chanakya cascade overhaul (CRITICAL bundle)

## Problem

When `chanakya run --agent auto` dispatches a task, the per-agent timeout is hardcoded to 300 seconds. If the first picked agent (typically claude-code) finishes its work but skips `task_complete()`, the harness times out at exactly 5 minutes and falls back to the next agent. The next agent starts in a fresh worktree and redoes everything from scratch. Observed live on B.8 dispatch (2026-05-01):

- `02:25:56` — claude-code started, did all writes (atomic-write.ts + 2 tests), ran `npm test`
- `02:30:57` — claude-code timed out (5:01 elapsed), no `task_complete` → cascade to **antigravity**
- `02:35:57` — antigravity timed out (5:00 elapsed) → cascade to **opencode**
- `02:40:18` — opencode finally finished (4:21) — total wall-clock 14:22 for a 3-min fix

Three coupled bugs cause this:

1. **M.1** — claude-code worker often exits without calling `task_complete()` (known regression: `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/feedback_claude_code_subagent_regression_2026_04_28.md`). The harness has no implicit-completion detection.
2. **M.2** — agent timeout is hardcoded 300s in `src/coordinator/run-coordinator.ts` / `src/runtime/harness.ts`. Not configurable, not adaptive to actual agent activity.
3. **M.3** — when fallback fires, the previous agent's worktree changes are discarded. Agent N+1 re-does the work.

## Fix (single bundled PR)

### M.1 — implicit-completion detection

In the harness loop (`src/runtime/harness.ts`) or coordinator (`src/coordinator/run-coordinator.ts`), after the worker process exits but before declaring failure:

1. Inspect the worker's worktree (`Sandbox.diffSinceBase` or equivalent) for new commits on a feature branch.
2. If the worktree has either (a) a pushed feature branch with commits beyond base, OR (b) a recent `gh pr create` whose URL appears in the worker's stdout buffer, treat it as implicit `task_complete` and emit a `task_complete` event with the recovered summary (PR URL + commit subject).
3. Add a structured event `task_complete:implicit` (or extend `task_complete` payload with `source: 'implicit'`) so this is visible in postmortems.
4. Also: prepend an explicit `"You MUST call task_complete(<PR URL>) at the end. Do not exit without it."` line into the worker prompt for `claude-code` specifically (the agent that skips most often).

### M.2 — adaptive + configurable timeout

In `src/coordinator/run-coordinator.ts` (or wherever the per-agent timer lives — find via `grep -n "5 \* 60\|300_000\|300000\|5 \* 60_000" src/`):

1. Replace the hardcoded `300_000` ms with a config: `process.env.CHANAKYA_AGENT_TIMEOUT_MS` (default 600_000 — give an honest agent 10 min, NOT 5).
2. Add an idle-watchdog: track timestamp of the last `tool_call` event for the running agent. If no tool_call for >120 s (configurable via `CHANAKYA_AGENT_IDLE_TIMEOUT_MS`), kill the agent. Activity-based, not wall-clock-based.
3. Default behavior: idle watchdog (120s) AND wall-clock cap (600s default). Either trigger ends the agent.

### M.3 — salvage cascade work

Before spawning the fallback agent in `src/coordinator/run-coordinator.ts`:

1. Inspect the previous agent's worktree (it should still exist on disk under `.chanakya/worktrees/<runId>-<taskId>` or `-aN`). If git status shows uncommitted changes OR a new feature branch with commits, salvage:
   - If the branch is pushed → emit `task_complete:salvaged` with the existing branch URL + skip the fallback (use `gh pr create` from harness if no PR yet).
   - If the branch is unpushed but has commits → orchestrator pushes the branch, opens PR, calls task_complete:salvaged. Skip fallback.
   - If only uncommitted changes → orchestrator commits as `[salvaged from agent X]`, pushes, opens PR, calls task_complete:salvaged. Skip fallback.
2. Only if salvage finds NOTHING → proceed with original fallback to next agent (in a fresh worktree as today).

## Tests

Add to `tests/unit/coordinator-cascade.test.ts` (new):

1. Configurable timeout: env var override is honored, defaults are correct.
2. Idle watchdog: agent with no tool_call for >idle threshold is killed; agent with regular tool_calls is not.
3. Implicit completion: simulate agent exit with a pushed feature branch + PR URL in stdout; assert `task_complete:implicit` is emitted with correct summary.
4. Salvage: simulate agent timeout with uncommitted worktree changes; assert orchestrator commits + pushes + emits `task_complete:salvaged` and does NOT spawn the fallback agent.
5. Cascade fallthrough: simulate agent timeout with TRULY empty worktree (no commits, no changes); assert fallback agent IS spawned (current behavior preserved when nothing to salvage).

## Constraints

- Files in scope (allowlist — DO NOT touch outside): `src/coordinator/run-coordinator.ts`, `src/runtime/harness.ts`, `src/runtime/sandbox.ts` (for the salvage helpers), `src/agents/claude-agent.ts` (only if the worker prompt prepend lives there), `tests/unit/coordinator-cascade.test.ts` (new), `tests/unit/harness*.test.ts` (only if existing tests need adjustment).
- Public API of `RunCoordinator`, `Harness`, `Sandbox` must stay backward-compatible. Add new env vars + new event types only.
- Do not add new dependencies.
- Run `npm run build && npm test` before push. All tests must pass.
- If a test you didn't touch fails because of these changes, INVESTIGATE — do not silently edit it. Report blockers via task_failed instead of editing out-of-scope tests.

## Git steps

1. `git checkout -b fix/p39-m1m2m3-cascade-overhaul`
2. Implement + tests
3. `git add` ONLY the in-scope files
4. `git commit -m "fix(p39-m1m2m3): cascade overhaul — implicit-complete + adaptive timeout + salvage"`
5. `git push -u origin fix/p39-m1m2m3-cascade-overhaul`
6. `gh pr create --title "fix(p39-m1m2m3): cascade overhaul" --body "<task summary + test evidence>"` — PR title scope MUST use dashes only (`p39-m1m2m3`), no slashes (lint regex `[a-z0-9-]+`)
7. Call `task_complete(<PR URL>)` — even if the PR creation step happened earlier in the run, end with this call.

If anything blocks (test failure you can't safely fix, missing context), call `task_failed("<one-line reason>")` instead. Do NOT edit out-of-scope files to make tests pass.
