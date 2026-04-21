# Finish: Phase 23 session threads — verify + PR

## Branch
Work already on `feat/p23-session-threads` (pushed to origin). Base: `origin/main`.

## Setup in your worktree
```bash
git fetch origin
git checkout feat/p23-session-threads
git reset --hard origin/feat/p23-session-threads
npm install
npm run build
```

## Verify
```bash
npm test
```

Handover notes a flaky `tests/unit/session.test.ts`. Investigate: likely a worktree interference issue from prior dispatches. Fix it — don't skip. Also check `chanakaya-stdio-server.test.ts` and `observer-server.test.ts` — all modified.

If fixes needed: amend the existing `wip(p23)` commit into proper conventional commit, OR add a follow-up fix commit. Prefer squash via `git commit --amend --no-edit` + push force only on this feature branch. Never force-push main.

## What's in this branch
- `src/memory/sqlite.ts` — threads table + events.thread_id column
- `src/runtime/session.ts`, `run-bus.ts`, `run-coordinator.ts` — threadId plumbing
- `src/runtime/chanakaya-stdio-server.ts` — spawn_agent/spawn_reviewer with threadId, new `get_thread_events` MCP tool
- `src/runtime/observer-server.ts` — /status threads list
- `src/cli/commands/threads.ts` + `src/cli/index.ts` — `chanakya threads <runId>` CLI
- `src/tools/register-task.ts` — thread-aware registration
- Tests updated

## Goal
Tests green → push → PR with clean title/body.

## Git steps
1. After tests green: `git push origin feat/p23-session-threads` (force only if you amended; else plain push)
2. `gh pr create --title "feat(p23): session threads — multi-agent coordination infra" --body "$(printf '## Task\nPhase 23 — Session threads infrastructure for multi-agent coordination.\n\n## Changes\n- SQLite: threads table, events.thread_id\n- Runtime: threadId plumbing through Session, RunBus, RunCoordinator\n- MCP: spawn_agent/spawn_reviewer create thread records; new get_thread_events tool\n- Observer: /status includes threads list\n- CLI: chanakya threads <runId> command\n\n## Plan reference\nhandover/phase-23-session-threads.md')"`
3. `task_complete(<PR URL>)`

If any push/PR step fails → `task_complete("PUSH_FAILED: <error>")`. Do NOT force-push any non-`feat/p23-*` branch.

## Out of scope
- Any other phase work
- Test skips as workaround (fix underlying bug)
- Touching main branch
