# Fix: chanakya-harness skill leaks into worker agent bootstrap

## Bug
`src/agents/bootstrap-content.ts` (AGENT_BOOTSTRAP_RULES) injects `@./skills/chanakya-harness/SKILL.md` into every spawned agent's GEMINI.md / CLAUDE.md. But chanakya-harness is an ORCHESTRATOR-only skill — it instructs agents "never read files, dispatch to sub-agents". Loading it into a worker tells the worker to dispatch instead of implementing → confusion, recursive dispatch attempts (see memory `feedback_chanakya_recursive_dispatch`), off-task hallucinations.

## Fix
Strip `chanakya-harness` reference from `AGENT_BOOTSTRAP_RULES` in `src/agents/bootstrap-content.ts`. Workers should only load skills relevant to IMPLEMENTING: typically `CLAUDE.md`, `session-handover`, `spawn-agent` (if present). Keep whatever non-orchestrator skills are currently bootstrapped.

### Target file
- `src/agents/bootstrap-content.ts` — remove the chanakya-harness entry from the list
- Any test that asserts the exact bootstrap content string

### Requirements
1. Remove `chanakya-harness/SKILL.md` from the injected bootstrap (grep the file to find exact line).
2. Keep other skill references intact (session-handover, spawn-agent, etc.).
3. Update any failing snapshot/test to match new content.

### Test
- Existing tests under `tests/unit/agents/` that touch bootstrap-content.
- If none, add one asserting `AGENT_BOOTSTRAP_RULES` does NOT contain "chanakya-harness".

### Out of scope
- Do NOT delete the `skills/chanakya-harness/` directory — orchestrator still uses it.
- Do NOT change adapter logic.

## Plan reference
Diagnostic session 2026-04-20, finding #3. Memory: `feedback_chanakya_recursive_dispatch.md`.

## Git steps (MUST enumerate)
1. `git checkout -b fix/worker-bootstrap-no-harness-skill`
2. Edit `src/agents/bootstrap-content.ts` + fix any test snapshots
3. `npm test` — all green
4. `git add src/agents/bootstrap-content.ts tests/**`
5. `git commit -m "fix(bootstrap): strip orchestrator-only chanakya-harness from worker skills"`
6. `git push origin fix/worker-bootstrap-no-harness-skill`
7. `gh pr create --title "fix(bootstrap): strip orchestrator skill from worker agents" --body "$(printf '## Task\nWorkers inherited chanakya-harness orchestrator skill → recursive dispatch attempts, off-task behavior.\n\n## Changes\n- Remove chanakya-harness entry from AGENT_BOOTSTRAP_RULES\n- Test: assert bootstrap does not leak orchestrator skills into workers\n\n## Plan reference\ndocs/tasks/fix-worker-bootstrap-leak.md')"`
8. Call `task_complete("<PR URL>")` with the actual URL.

If push or PR fails: `task_complete("PUSH_FAILED: <error>")`.
