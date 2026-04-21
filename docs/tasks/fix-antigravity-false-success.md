# Fix: antigravity adapter reports success on empty runs

## Bug
`src/agents/antigravity-cli-agent.ts` declares `isOneShot(): true`. Harness (`src/runtime/harness.ts`) treats `process_exit` as success unconditionally for one-shot adapters, using stdout (often empty) as the summary. Result: sub-agent exits in <200ms with 0 tool_calls and chanakya reports `completed`. Also, `available()` only runs `ag --version` / `ag run --help`, never validating MCP connectivity or confirming the invoked subcommand actually works.

Per project memory, `ag chat` and `ag models` are confirmed working; `ag run` (currently used by the adapter) is unverified and may be the wrong subcommand.

## Fix

### Target files
- `src/agents/antigravity-cli-agent.ts`
- `src/runtime/harness.ts` — the one-shot success branch after `process_exit`

### Requirements
1. **Verify the invoked subcommand.** Run `ag --help` and `ag run --help` manually (you can `execFileSync` or just inspect docs) to confirm whether `ag run -m <model> <intent>` is a real subcommand. If `ag run` is invalid, switch to the correct one (likely `ag chat` with appropriate flags based on the existing adapter code). Document the choice in a code comment referencing what `ag --help` says.

2. **Harden the success check for one-shot adapters.** In the harness, do NOT mark success solely on clean exit. Require ALL of:
   - exit code 0
   - at least one of: non-empty stdout, OR an emitted `tool_call_end` event, OR a `task_complete` event in the events file
   - If none of the above, mark the run as `partial` with a clear summary: `"agent exited cleanly with no output or tool activity"`.

3. **`available()` should actually probe.** Replace or augment the `--help` check with a lightweight invocation that proves the MCP connection works — e.g., `ag run "reply with: ok"` or equivalent, parsed for non-empty response with a 10s timeout. If that's too heavy, at minimum test that `ag run --help` returns 0 AND prints something recognizable (the current test only checks exit code).

### Test
Add unit tests:
- Mock child process for antigravity: zero-length stdout + exit 0 → harness produces `status: partial` with the described summary, NOT `success`.
- Mock child process: non-empty stdout + exit 0 → harness produces `status: success`.
- (Optional) available() unit test asserting more than exit code is checked.

Place tests in `tests/unit/runtime/` or `tests/unit/agents/` matching existing convention.

### Out of scope
- Do NOT touch Gemini or Claude adapter logic.
- Do NOT change `AGENT_STDIO_CONFIG` in `src/agents/constants.ts`.
- Do NOT introduce new dependencies.

## Diagnostic context
Session 2026-04-20, finding #2. Memories: `feedback_agent_adapter_observability_gaps.md`, `project_chanakya_antigravity_agent.md`, `feedback_antigravity_complex_tasks.md` (empty task_complete on complex impl).

## Git steps
1. `git checkout -b fix/antigravity-false-success`
2. Implement + tests
3. `npm test` — new tests green; acknowledge unrelated pre-existing failures
4. `git add src/agents/antigravity-cli-agent.ts src/runtime/harness.ts tests/**/antigravity* tests/**/one-shot*`
5. `git commit -m "fix(antigravity): require stdout or tool activity before marking success"`
6. `git push origin fix/antigravity-false-success`
7. `gh pr create --title "fix(antigravity): guard against false success on empty runs" --body "$(printf '## Task\nAntigravity one-shot adapter reported success on <200ms empty runs. Harden success check + verify subcommand.\n\n## Changes\n- Require exit=0 + (non-empty stdout OR tool_call OR task_complete) before marking one-shot success\n- Partial status + explicit summary otherwise\n- Verify ag run subcommand is correct (switch if not)\n- available() probe strengthened\n- Unit tests cover both success and partial paths\n\n## Plan reference\ndocs/tasks/fix-antigravity-false-success.md')"`
8. Call task_complete with the PR URL.
