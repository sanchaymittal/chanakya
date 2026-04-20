# Fix: claude-code sub-agent broken in chanakya

## Symptoms

Running `chanakya run "..." --agent claude-code` produces:
- Only `agent_started` event fires (agent=claude-code, mcpUrl=http://127.0.0.1:PORT)
- No tool calls, no `task_complete`, no further events
- Run exits `completed` with status `partial`, 0/1 tasks done
- ~9 seconds wall time
- No worktree is provisioned for the run

Meanwhile, `--agent gemini` works correctly (worktree created, tool calls flow, task_complete fires, PRs created).

## Probe run reference (already captured, do not re-run)

- Parent runId: `9caed761-bbe7-402b-8ce1-03f14cb203dc`
- Child runId: `aafcba11-605e-4592-95d8-6c2e2480f498`
- Events file: `.chanakya/events/aafcba11-605e-4592-95d8-6c2e2480f498.jsonl`
- State: `.chanakya/runs/aafcba11-605e-4592-95d8-6c2e2480f498/` has only `observer-url`, no state.json

## Your mission

1. **Diagnose** the root cause. Start by comparing the Gemini adapter (known working) with the Claude adapter:
   - `src/agents/claude-code/` (or wherever claude-code adapter lives)
   - `src/agents/gemini/` (reference implementation)
   - Check how each is spawned, how MCP server URL is passed, how tools are configured, how the prompt is built

2. **Likely suspects** (verify, don't assume):
   - MCP URL not being passed to Claude CLI via `--mcp-config` or equivalent
   - Claude CLI process spawned but immediately exits (check stderr/stdout capture)
   - MCP server not reachable from Claude process (auth? port binding? localhost vs 127.0.0.1?)
   - Tool schemas not registered so Claude has nothing to call
   - Prompt missing `task_complete` instruction or MCP tool names
   - Worktree provisioning gated on agent type — check `src/runtime/` for agent-specific worktree logic

3. **Reproduce locally** with a minimal probe to confirm your diagnosis. Something like:
   ```bash
   node dist/cli/index.js run "echo test" --agent claude-code 2>&1
   ```
   Then inspect `.chanakya/runs/<runId>/` and `.chanakya/events/<runId>.jsonl` to see where the flow dies.

4. **Fix** the root cause. Keep scope minimal — do NOT refactor unrelated code. Do NOT add features. Just make `--agent claude-code` behave like `--agent gemini`: worktree provisioned, agent does work, task_complete called, events flow.

5. **Test** your fix with the same minimal probe:
   ```bash
   node dist/cli/index.js run "list 3 files in current directory, then call task_complete" --agent claude-code 2>&1
   ```
   Verify: worktree created, tool_call events appear, task_complete event fires, status = `succeeded` not `partial`.

6. **Write a unit or integration test** that would have caught this regression. Add to `tests/`. Keep it small.

7. **Commit, push, PR**:
   - Branch: `fix/claude-code-subagent`
   - Conventional commit: `fix(agents): <root-cause-summary>`
   - PR body:
     ```
     ## Task
     Fix claude-code sub-agent broken in chanakya run

     ## Root cause
     <your diagnosis>

     ## Fix
     - <change 1>
     - <change 2>

     ## Test
     - <test added>
     - Probe run succeeded: <runId>
     ```

8. **Call `task_complete(<PR URL>)`**. If push or PR fails, call `task_complete("PUSH_FAILED: <error>")`.

## Constraints

- **Do not** regress the Gemini adapter. Run Gemini probe too if your changes touch shared code.
- **Do not** skip the test — this bug has recurred per memory (`feedback_chanakya_claude_agent_broken.md`).
- **Work in your worktree** — do not touch main.
- **If root cause is unfixable** (e.g., Claude CLI fundamentally can't run as sub-agent because of auth/session constraints), document this in the PR body as a `chore(docs):` update to CLAUDE.md / feedback memory explaining why, and explicitly mark `--agent claude-code` as unsupported in the CLI help text. Then PR that documentation fix.
