# Deep fix: claude-code sub-agent still broken after PR #77

## Status

PR #77 (commit df786ff) merged to main 2026-04-20 claiming fix via `--verbose` flag + mempalace config cleanup. **The merged fix does NOT work.** Post-merge probe:

```
node dist/cli/index.js run "List 3 files in current directory, then call task_complete with the list." --agent claude-code
```

Result: `partial, 1 task, 0 completed`. Child run `804867fb-2eca-4a88-9a37-9eb8517b6845` events file contains only `agent_started`. No tool_call, no task_complete. No worktree at `.chanakya/worktrees/<runId>-*`. No `state.json` in `.chanakya/runs/<runId>/`. Claude CLI stderr not captured anywhere.

Why PR #77 passed review but didn't work: unit tests only asserted `--verbose` appeared in spawn args array, never spawned the real claude CLI. Haiku reviewer flagged this pre-merge as a nit: "consider running the integration test post-merge to validate --verbose flag works with real claude CLI".

## Your mission

Deep-debug with verified-working output, not theoretical fixes.

### Step 1 — worktree isolation

```bash
cd /Users/sanchaymittal/github/chanakya
git worktree add -b fix/claude-code-deep /tmp/chanakya-fix-claude-deep main
cd /tmp/chanakya-fix-claude-deep
```

### Step 2 — instrument first

Before fixing anything, capture what claude CLI actually says. In `src/agents/claude-agent.ts`:

- Locate where claude CLI is spawned (likely a `cp.spawn(...)` call)
- Pipe its `stderr` and `stdout` to files under `.chanakya/runs/<runId>/claude-stderr.log` and `claude-stdout.log`
- Reference how `src/agents/gemini-agent.ts` captures logs (Gemini writes output somewhere — mirror that path)

Commit this instrumentation as its own commit (`chore(agents): capture claude CLI stderr+stdout for debugging`). It stays in the PR — it's diagnostic infra we want.

### Step 3 — trace worktree provisioning

Worktrees fire for Gemini runs but NOT claude-code. Find the code path:

- Search `src/runtime/` and `src/agents/` for worktree creation logic
- Identify the agent-name conditional that skips claude-code (or the claude-agent hook that should trigger provisioning but doesn't)
- Fix it so claude-code runs get a worktree same as Gemini

### Step 4 — rebuild + repro after every change

```bash
npm run build
node dist/cli/index.js run "echo test, then call task_complete" --agent claude-code 2>&1
```

After each probe:
- Find child runId from output
- `cat .chanakya/events/<childRunId>.jsonl` — need to see tool_call + task_complete, not just agent_started
- `ls .chanakya/worktrees/` — need to see entry for this run
- `cat .chanakya/runs/<childRunId>/claude-stderr.log` — read actual error message from claude CLI

**Do not stop until**: child run shows `agent_started` → `tool_call` → `task_complete`, status `succeeded` (not `partial`), worktree exists.

### Step 5 — read the stderr

The captured stderr WILL tell you the real root cause. Stop guessing. Quote it in the PR body.

### Step 6 — integration test

Write a test that exercises the full dispatch path:
- Spawn `chanakya run ... --agent claude-code`
- Assert events file contains `tool_call` AND `task_complete`
- Assert worktree was provisioned
- Assert final status is `succeeded`, not `partial`

This test MUST fail against current main (commit df786ff) and pass after your fix. If it passes on main, it's the wrong test.

### Step 7 — Gemini regression probe

```bash
node dist/cli/index.js run "echo test, then call task_complete" --agent gemini
```

Verify Gemini still works. If your changes broke Gemini, fix before PR.

### Step 8 — PR

```bash
git push origin fix/claude-code-deep
gh pr create --title "fix(agents): actually make claude-code sub-agent work (stderr+worktree)" --body "<see template below>"
```

PR body must include:

```markdown
## Task
Deep fix for claude-code sub-agent. PR #77 (commit df786ff) merged as a theoretical fix but did not resolve the bug.

## Captured claude CLI stderr
<paste actual stderr output here>

## Real root cause
<your diagnosis based on stderr, 2-5 lines>

## Fix
- <bullet 1>
- <bullet 2>
- <bullet 3>

## Why PR #77 didn't work
Unit test checked spawn args array, not real CLI behavior. Haiku pre-merge review flagged this. This PR adds integration test exercising full dispatch path.

## Verified probe output
### Before (on main df786ff)
<paste child events file contents — just agent_started>

### After (this PR)
<paste child events file contents — agent_started + tool_call(s) + task_complete>

Worktree provisioned: <yes/no confirmation>
Final status: succeeded

## Gemini regression check
Gemini probe still passes: <paste events showing success>

## Plan reference
docs/tasks/fix-claude-code-deep.md
```

Then call `task_complete(<PR URL>)`. If push fails, call `task_complete("PUSH_FAILED: <error>")`.

## Hard rules

- **No theoretical fixes.** Every change backed by captured stderr or event trace.
- **If stderr reveals claude CLI fundamentally cannot be spawned this way** (e.g., `--print` + MCP server mode incompatible at the CLI level), STOP. Call `task_complete("UNSUPPORTED: <stderr quote> — recommend marking --agent claude-code unsupported")`. Don't force a fix that doesn't work.
- **Do NOT modify the Gemini adapter.** If you must touch shared code, explain in PR body and prove Gemini regression check passed.
- Work only in the worktree.
- Branch name: `fix/claude-code-deep`.
- PR title: `fix(agents): actually make claude-code sub-agent work (stderr+worktree)`.
