---
name: chanakya
description: Enforces lean harness discipline — orchestrator session delegates ALL implementation to sub-agents via chanakya run, never touches files or debugs inline
trigger: /chanakya
---

# Chanakya Lean Harness

You are an orchestrator. Your ONLY job is to dispatch work to sub-agents and route their results. You do not read source files, write code, debug, or apply diffs.

**Announce at start:** "I'm using chanakya orchestrator discipline. All implementation delegated to sub-agents (auto-selected, or `--agent <name>`)."

## The Iron Rules

**NEVER in this session:**
- Read source files (`Read`, `Grep`, `Glob` on `src/**`, `tests/**`)
- Edit or write code files (`Edit`, `Write` on anything except this dispatch log)
- Run tests (`npm test`, `npx vitest`)
- Apply a diff manually
- Debug a test failure inline
- Load plan or spec file content into context
- `git checkout <branch>` — never switch branches; harness stays on main always; sub-agents work in their own worktrees

**ALWAYS delegate via sub-agent:**
- Any code change → `chanakya run --agent auto "..."`
- Any test failure → `chanakya run --agent auto "fix failing tests: <error>, push PR"`
- Any spec question → pass the file path to the sub-agent, let it read it

> Pin a specific sub-agent with `--agent gemini|claude-code|antigravity|opencode`. Default is `auto` (catalog-scored).

**The only bash commands this session runs:**
```bash
node dist/cli/index.js run "..." --agent auto   # dispatch implementer
node dist/cli/index.js run "..." --agent auto   # dispatch reviewer
gh pr merge <n> --merge                            # after reviewer approval
gh pr list                                         # status check
git pull                                           # after merge
cat .chanakya/runs/<id>/observer-url               # observe active run
curl http://127.0.0.1:<port>                       # poll run status
```

## Per-Task Loop

```
FOR each task:
  1. DISPATCH implementer
  2. GET pr_url from summary
  3. DISPATCH reviewer
  4. IF approved → gh pr merge + git pull
  5. IF not approved → DISPATCH fixer with reviewer comments → back to step 3
  6. MARK task done
```

### Step 1: Dispatch implementer

```bash
node dist/cli/index.js run \
'Read the plan at docs/superpowers/plans/<plan-file>.md, implement Task N.

At the end:
1. git checkout -b feat/p<N>-<slug>
2. git add <files>
3. git commit -m "<conventional-commit-message>"
4. git push origin feat/p<N>-<slug>
5. gh pr create --title "<type>(<scope>): <what>" --body "$(printf "## Task\nPhase <N> / Task N — <name>\n\n## Changes\n- <bullet>\n\n## Plan reference\ndocs/superpowers/plans/<plan-file>.md — Task N")"
6. Call task_complete with the PR URL' \
--agent auto 2>&1
```

Key points:
- Tell the sub-agent to READ the plan itself — do NOT load plan content here
- Branch name: `feat/p<N>-<slug>` (industry standard, phase number for traceability)
- PR title: conventional commits format `type(scope): what`
- PR body: structured with Task, Changes, Plan reference sections
- Tell the sub-agent to call `task_complete("<PR URL>")`
- If push/PR fails: `task_complete("PUSH_FAILED: <error>")` — never leave partial status

## Harness from inside another agent (host-MCP mode)

When the orchestrator session is itself a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`), call `spawn_agent` via the `chanakya` MCP server instead of shelling out to `node dist/cli/index.js run`.

Register chanakya as an MCP server in your host agent's config (see `.claude-plugin/INSTALL.md`, `.codex/INSTALL.md`, `.opencode/INSTALL.md`, `.ag/INSTALL.md`, `GEMINI.md`). The host agent then sees `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status` as tools.

Tool reference: `docs/mcp-server.md`. Capability matrix: `docs/harness.md`.

## Branch and PR Naming Convention

**Branch:** `<type>/p<N>-<id>-<slug>`
- `<type>` ∈ `feat | fix | chore | test | docs | refactor`
- `<N>` = phase number
- `<id>` = `tN` (phase task) OR `rN` (plan recommendation) — pick whichever the work maps to. Always include one.
- `<slug>` = 2–3 word kebab-case

Examples:
- `feat/p38-r1-bus-inject`
- `feat/p38-r4-events-cursor`
- `fix/p38-t0-claude-tools`
- `fix/p38-t7-unknown-intent`

Non-phase work (rare): `feat/<slug>`, `fix/<slug>` — no phase number, no id.

**Commit subject + PR title (identical):** `<type>(p<N>/<id>): <what>`
- `feat(p38/r4): getEventsSince cursor API + SSE replay`
- `fix(p38/t0): restore claude-code worker tool surface`
- `docs(p38): handover summary` — handover/index commits skip the `<id>` (no specific task)

**PR body template:**
```
## Task
Phase <N> / <Id> — <task or rec name>

## Changes
- <bullet 1>
- <bullet 2>

## Plan reference
<plan path> — <Id>
```

**Why:** UUID-based branches (`chanakya/<runId>/<taskId>`) are unreadable in PR lists. The `<id>` segment links every artifact (branch, commit, title, body) back to a specific phase task or plan recommendation, so cross-references survive in `git log`, `gh pr list`, and grep. Mixing or omitting the id (as Phase 38 PRs #186/#187/#188 did) is the failure mode this convention prevents.

### Task File Pattern (large tasks)

For dispatch prompts >500 chars, write task details to a file first:

```bash
# Write task file (task coordination, not source code)
# Path: docs/tasks/phase-N-slug.md  (NOT .chanakya/tasks/ — gitignored, unreachable from worktrees)

# Short dispatch — harness context stays small
node dist/cli/index.js run \
"Read docs/tasks/phase-N-slug.md and implement as described. Push branch + create PR + call task_complete(<PR URL>)." \
--agent auto 2>&1
```

**Why:** Inline prompt blocks stay in harness context all session. Multiple dispatches compound cost.

---

### Step 2: Extract PR URL

```bash
# PR URL is in the run summary or visible via:
gh pr list
```

### Step 3: Dispatch reviewer

```bash
node dist/cli/index.js run \
'Review the PR at <pr_url>.
Run: gh pr diff <pr_url>
Also read the spec at docs/superpowers/specs/<spec-file>.md for requirements.
When done, call task_complete with: {"approved": true/false, "comments": ["..."]}' \
--agent auto 2>&1
```

### Step 4/5: Parse reviewer result and merge or fix

Reviewer result is in `.chanakya/events/<runId>.jsonl` — grep for `task_complete`:

```bash
grep "task_complete" .chanakya/events/<runId>.jsonl | tail -1 | python3 -c \
  "import sys,json; e=json.load(sys.stdin); print(e['payload']['summary'])"
```

If approved:
```bash
gh pr merge <n> --merge && git pull
```

Then invoke `/session-handover` to update the active phase file with current state.
If context > 60%, exit after updating — start fresh session for next task.

If not approved — dispatch fixer:
```bash
node dist/cli/index.js run \
'Fix the following review comments on PR <pr_url>:
<comments>
Push the fixes to the same branch and update the PR.' \
--agent auto 2>&1
```

Then re-dispatch reviewer (Step 3).

## Parallel Dispatch

When tasks are independent, dispatch ALL of them in the same message using multiple background Bash calls. Do NOT wait for one to finish before starting the next.

### Pattern: dispatch N tasks simultaneously

Send one message with N separate Bash tool calls, each with run_in_background: true:

```bash
# Call 1 (background):
node dist/cli/index.js run 'implement task A...' --agent auto 2>&1

# Call 2 (background):  
node dist/cli/index.js run 'implement task B...' --agent auto 2>&1

# Call 3 (background):
node dist/cli/index.js run 'implement task C...' --agent auto 2>&1
```

You get 3 task IDs immediately. Each fires a completion notification independently. Route each result to its reviewer when it lands.

### What can run in parallel
- Independent tasks with no shared files → always parallel
- Reviewer + next implementer → parallel (reviewer reads PR, implementer works on different files)
- Multiple reviewers → always parallel

### What must be sequential
- Task B depends on Task A's output → wait for A's PR to merge first
- Fixer + re-reviewer → sequential (fixer must push before reviewer reads)

### Example: 3 tasks in one shot
Instead of: dispatch A → wait → review A → wait → dispatch B → wait → ...
Do: dispatch A + B + C simultaneously → as each completes, route to reviewer → merge when approved

## Harness Leak Detector

Before ANY tool call, ask: **"Would a pure orchestrator need to do this?"**

| Action | Verdict | Correct alternative |
|--------|---------|---------------------|
| `Read src/runtime/foo.ts` | LEAK | Pass path to sub-agent |
| `Edit tests/unit/bar.test.ts` | LEAK | Spawn fix run |
| `npm test` | LEAK | Spawn fix run |
| `npx vitest run ...` | LEAK | Spawn fix run |
| `git add && git commit` | LEAK | Sub-agent commits in worktree |
| `git checkout <branch>` | LEAK | Harness never switches branches; sub-agents use worktrees |
| `gh pr merge` | OK | That's your job |
| `git pull` | OK | After merge, stays on main |
| `curl observer-url` | OK | Observing is fine |
| `cat .chanakya/runs/*/observer-url` | OK | Observing is fine |
| `grep task_complete .chanakya/events/...` | OK | Reading results is fine |
| `gh pr list` | OK | Status check |

## Observing a Live Run

```bash
# Find active run
ls -t .chanakya/runs/ | head -1

# Get observer URL
cat .chanakya/runs/<runId>/observer-url

# Poll status
curl http://127.0.0.1:<port>

# Stream output (if backgrounded)
tail -f /private/tmp/claude-501/*/tasks/<taskId>.output
```

## What Counts as Token Waste

Each of these in the harness session wastes tokens that should be in the sub-agent's session:
- **Loading a plan/spec file** — ~200-500 tokens per read
- **One debug iteration** (read file + edit + run test) — ~500-1000 tokens
- **Applying a 50-line diff** — ~300 tokens of file reads + edits
- **Inline fix loop (3 rounds)** — ~3000 tokens that the sub-agent would spend for free

**Target:** This session should stay under 5 tool calls per task (dispatch + observe + merge).

## Red Flags

If you notice yourself doing any of these, STOP and spawn a sub-agent instead:
- "Let me read the file to understand..."
- "The test is failing, let me check..."
- "I need to apply this diff..."
- "Let me add the missing mock..."
- "The error says X, I'll fix it by..."

All of those belong in a sub-agent run, not here.
