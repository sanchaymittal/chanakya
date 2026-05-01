# Fix B.3 — Finish F-09 cross-process completion check

## Problem

`src/runtime/session.ts:87-92,123-134` — F-09 was supposed to eliminate the O(polls × events) re-parse of JSONL on every `Session.isComplete()` poll. The current fix only sets `_complete = true` when the orchestrator's *same Session instance* calls `append('task_complete')`. When a sub-agent writes the event via JSONL from a child process (the actual hot path through `subagent-mcp-stdio`), the orchestrator's Session falls through to `events()` and re-reads the entire file every 500 ms.

## Fix

1. In `Session.isComplete()` (`src/runtime/session.ts:123-134`), replace the JSONL re-read with an indexed SQLite probe:

   ```sql
   SELECT 1 FROM events WHERE thread_id = ? AND type = 'task_complete' LIMIT 1
   ```

   Use the existing `getDb()` from `src/memory/sqlite.ts`. better-sqlite3 is synchronous and fast.

2. Verify there is an index on `events(thread_id, type)`. If not, add one in the next migration (see `src/memory/sqlite.ts` schema setup).

3. Keep the same-instance fast path (`_complete` boolean) — that is still correct and the cheapest check.

4. Add a vitest test in `tests/unit/session-completion-cache.test.ts` that:
   - Writes a `task_complete` event for a thread via a separate writer (simulating the cross-process case — write via the SQLite path or via JSONL + DB sync).
   - Verifies `Session.isComplete()` returns true without doing a full JSONL re-read.
   - Verifies the implementation does not regress for the in-process / `markComplete` path.

## Constraints

- Files in scope: `src/runtime/session.ts`, `src/memory/sqlite.ts` (only if a new index is needed), `tests/unit/session-completion-cache.test.ts`.
- Do not touch unrelated source.
- Run `npm run build && npm test` before push.

## Git steps

1. `git checkout -b fix/p39-b3-session-complete-sqlite`
2. Implement + tests
3. `git add` in-scope files
4. `git commit -m "fix(p39/b3): SQLite-indexed isComplete probe for cross-process task_complete"`
5. `git push -u origin fix/p39-b3-session-complete-sqlite`
6. `gh pr create --title "fix(p39/b3): SQLite-indexed isComplete" --body "<scope + perf reasoning>"`
7. `task_complete` with PR URL
