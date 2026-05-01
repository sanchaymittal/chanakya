# Fix B.4 — LRU-bound Phoenix exportedRuns Set

## Problem

`src/observability/phoenix/tailer.ts:145` — `exportedRuns` is a module-scoped `Set<string>` that records every runId already exported to Phoenix. It is never cleared. In long-lived `chanakya observe` daemon mode, the Set grows monotonically (~36 B per runId; ~36 KB / 1k runs). Slow leak.

## Fix

1. Replace the unbounded Set with a small LRU cache (cap 10 000 entries). Use a simple `Map`-based LRU (Map preserves insertion order; on `add`, if size > cap, delete the oldest key) — no new dependency needed.
2. Make the cap configurable via env var `CHANAKYA_PHOENIX_EXPORTED_LRU_CAP` (default 10000) so operators can tune for very-long-running observers.
3. Add a vitest test in `tests/observability/phoenix/tailer.test.ts` (extend, don't replace) that:
   - Inserts cap+1 runIds and verifies the Set size stays at cap.
   - Verifies the oldest runId is evicted (re-inserting it re-exports — that's correct).
   - Verifies normal cap-bounded behavior in the under-cap case.

## Constraints

- Files in scope: `src/observability/phoenix/tailer.ts`, `tests/observability/phoenix/tailer.test.ts`.
- Do not change the export semantics (terminal-event gate from F-08 stays intact).
- Run `npm run build && npm test`.

## Git steps

1. `git checkout -b fix/p39-b4-phoenix-lru`
2. Implement + tests
3. `git add` in-scope files
4. `git commit -m "fix(p39/b4): LRU-bound Phoenix exportedRuns to prevent observer leak"`
5. `git push -u origin fix/p39-b4-phoenix-lru`
6. `gh pr create --title "fix(p39/b4): LRU-bound Phoenix exportedRuns" --body "<scope + leak rationale>"`
7. `task_complete` with PR URL
