# Fix B.1 — RollingBuffer one-shot truncation regression

## Problem

`src/runtime/harness.ts:177-204` — for `isOneShot()` agents (antigravity, opencode), the harness uses captured stdout as the success summary via `session.markComplete?.(stdout)`. The 1 MB rolling-buffer cap added by p39/f04 silently truncates the summary to the *trailing* 1 MB whenever stdout exceeds the cap. AG often skips `task_complete` and falls back to this stdout-as-summary path, so this is the active failure mode for verbose AG runs (see `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/feedback_antigravity_complex_tasks.md`).

A second related bug: `parseClaudeTokens` at `src/runtime/harness.ts:49` splits the full stdout buffer on newlines and `JSON.parse`s each line. A single result line >1 MB will be chopped at the buffer boundary and silently lose token stats.

## Fix

1. Extract `RollingBuffer` from `src/runtime/harness.ts:20-46` into its own module `src/runtime/rolling-buffer.ts`. Re-export from `harness.ts` for back-compat or update imports inside the repo.
2. Change the success-summary path so one-shot agents do NOT lose leading content. Two acceptable shapes:
   - **Preferred**: when `agent.isOneShot?.()` is true, capture stdout into an unbounded buffer (or a much larger cap, e.g. 16 MB) reserved for the `markComplete?.(stdout)` call. The 1 MB rolling cap stays in place for the streamed-event path of normal agents. Document the asymmetry in code comments.
   - **Alternative**: keep one rolling buffer but record total bytes written; when truncating, prepend a synthetic `[truncated N bytes from start]` header so the operator sees that data was dropped.
3. Make `parseClaudeTokens` robust to truncation: walk the stdout buffer from the END and extract only the last well-formed JSON object whose `type === 'result'` (or whatever the current shape is). Don't re-split + re-parse the whole concat.
4. Add a vitest regression test in `tests/unit/harness-oneshot-success.test.ts` (or a new file) that:
   - Simulates a one-shot agent emitting >2 MB of stdout ending with a meaningful summary line.
   - Asserts the leading content is preserved (or the truncation marker appears) when the harness invokes `markComplete`.
   - Asserts `parseClaudeTokens` still parses the trailing result line correctly.

## Constraints

- Do NOT change the behavior for non-one-shot (Claude / Gemini) agents — they already stream tokens via JSONL events; their stdout is bounded for sound reasons.
- Do not touch unrelated files. Files in scope: `src/runtime/harness.ts`, `src/runtime/rolling-buffer.ts` (new), `src/runtime/token-parser.ts` (only if `parseClaudeTokens` is moved there), `tests/unit/harness-oneshot-success.test.ts` (or a new test file).
- Run `npm run build && npm test` before push. All tests must pass.

## Git steps

1. `git checkout -b fix/p39-b1-rolling-buffer`
2. Implement + tests
3. `git add` only the in-scope files
4. `git commit -m "fix(p39/b1): unbounded summary buffer for one-shot agents + walk-from-end token parser"`
5. `git push -u origin fix/p39-b1-rolling-buffer`
6. `gh pr create --title "fix(p39/b1): rolling-buffer one-shot truncation" --body "<task summary + test evidence>"`
7. Call `task_complete` with the PR URL
