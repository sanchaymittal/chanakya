# Fix: Agent stderr lost on early exit

## Bug
Sub-agent adapters (claude-code, gemini, antigravity) all pipe stderr, but `src/runtime/harness.ts:59-67` captures chunks into in-memory buffer (`errChunks`). When agent crashes fast (e.g., Claude CLI with bad args, Gemini quota exhausted), process exits before harness flushes anything to disk. Result: `.chanakya/events/<runId>.jsonl` has only `agent_started` — zero diagnostic info for user.

## Fix
Write stderr chunks progressively to a per-run log file AS they arrive. Also ensure final events are flushed on process exit.

### Target files
- `src/runtime/harness.ts` — the stdio capture section (~line 59-118 area, where `errChunks.push(chunk)` lives and where `process_exit` is emitted)
- Add stderr log to each run directory at `.chanakya/runs/<runId>/stderr.log`

### Requirements
1. On first stderr chunk arrival, open a WriteStream to `.chanakya/runs/<runId>/stderr.log` (create dir if missing).
2. Pipe every subsequent chunk to that stream (append mode, flushing each write).
3. Close stream on child process exit.
4. Keep in-memory `errChunks` for the summary field in `process_exit` event — do NOT remove existing behavior.
5. Ensure the events JSONL file is flushed/fsync'd before the harness process exits (prevents truncation on fast crashes). If events are written via `fs.appendFileSync`, that's already sync — just confirm. If via a stream, call `.end()` and await.

### Test
Add a unit test in `tests/unit/runtime/` or integration test in `tests/integration/`:
- Spawn a fake agent that writes to stderr then exits with code 1.
- Assert `.chanakya/runs/<runId>/stderr.log` exists and contains expected stderr text.
- Assert `.chanakya/events/<runId>.jsonl` ends with a valid `process_exit` line.

### Out of scope
- Do NOT change adapter stdio configs (`src/agents/constants.ts`).
- Do NOT modify adapter files — only harness.
- Do NOT rework event emission; only ensure flush-before-exit.

## Plan reference
Diagnostic from session 2026-04-20: finding #1 (stderr capture) unblocks findings #2 (antigravity false success) and #3 (Gemini off-task) because we currently cannot see what broken agents actually say.

## Git steps (MUST enumerate)
1. `git checkout -b fix/stderr-capture-to-file`
2. Implement + add test
3. Run `npm test` — all green
4. `git add src/runtime/harness.ts tests/**/stderr*.ts`
5. `git commit -m "fix(harness): persist agent stderr to run log file"`
6. `git push origin fix/stderr-capture-to-file`
7. `gh pr create --title "fix(harness): persist agent stderr to disk" --body "$(printf '## Task\nFix diagnostic blind spot — stderr was in-memory only, lost on early agent exit.\n\n## Changes\n- Stream stderr chunks to .chanakya/runs/<runId>/stderr.log as they arrive\n- Flush events JSONL on harness exit\n- Unit test: fake agent writes stderr + exits 1 → log + process_exit event present\n\n## Plan reference\ndocs/tasks/fix-stderr-capture.md')"`
8. Call `task_complete("<PR URL>")` with the actual URL.

If push or PR fails: `task_complete("PUSH_FAILED: <error>")` — do NOT leave partial status.
