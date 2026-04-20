# Fix: enforce harness session runs in dedicated worktree

## Bug
Orchestrator Claude session runs in the main repo directory at `/Users/sanchaymittal/github/chanakya`. No chanakya code mutates the working branch, but the orchestrator's direct `git` operations (after `gh pr merge`, during `git pull`) can leave main in a drifted state — observed 2026-04-20: branch drifted to `feat/agent-dynamic-models` and `git pull origin main` merged main onto that branch.

Sub-agents (Gemini, Claude via Agent tool) already isolate into `.chanakya/worktrees/` or `.claude/worktrees/`. The orchestrator does not. This asymmetry is the root of branch drift.

## Fix
Conservative: warn-only enforcement via a SessionStart hook. Do NOT auto-cd (too magical) and do NOT fail the session (blocks legitimate non-orchestrator work).

### Target files
- `.claude/settings.json` (or `settings.local.json` if repo-local personal) — add a SessionStart hook
- A new script at `scripts/check-harness-worktree.sh` — the hook entry point
- `AGENTS.md` — document the convention
- `skills/session-handover/SKILL.md` or equivalent — reference the convention

### Requirements
1. **Convention:** harness orchestrator session runs in `<repo-root>/../chanakya-harness` (sibling dir, git worktree tracking `origin/main`). Name is fixed.

2. **Setup script** at `scripts/setup-harness-worktree.sh` (idempotent):
   - Check if `../chanakya-harness` exists as a git worktree. If not, `git worktree add ../chanakya-harness main`.
   - Echo the cd command the user should run.
   - Does NOT modify the current shell.

3. **SessionStart hook** at `scripts/check-harness-worktree.sh`:
   - Detect if the session is running in the main repo (pwd == `<repo>/<repo>` pattern) vs in the harness worktree.
   - If in main repo, print a warning to additionalContext: "⚠️ Harness session detected in main repo dir. Recommended: `bash scripts/setup-harness-worktree.sh && cd ../chanakya-harness`. Running here risks branch drift."
   - If in the dedicated harness worktree, print "✓ Harness worktree verified."
   - Does NOT block the session; warn-only.

4. **Settings wiring:** add the hook entry to `.claude/settings.local.json` (personal, gitignored per memory `feedback_settings_local_json.md`) — NOT `.claude/settings.json` (tracked). The tracked settings file is for shared config only.

5. **Docs:**
   - `AGENTS.md` — add a short "Orchestrator Worktree" section describing the convention with the setup command.
   - Any existing mention of harness discipline should gain a one-line note about the worktree.

### Test
- A unit or shell-script test that runs `scripts/check-harness-worktree.sh` in two simulated environments (main repo dir, dedicated worktree dir) and asserts the correct message.
- If existing tests only cover TypeScript, a bash test script in `scripts/test-check-harness-worktree.sh` is acceptable.

### Out of scope
- Do NOT modify `src/runtime/harness.ts` (that's the sub-agent spawn module, not the orchestrator).
- Do NOT make the hook blocking / failing — warn only.
- Do NOT auto-create the worktree on session start (noisy); setup is a separate explicit command.
- Do NOT touch sub-agent worktree logic.

## Diagnostic context
Session 2026-04-20, finding #5. Memories: `feedback_harness_not_sandboxed.md`, `feedback_divergence_recovery.md`, `feedback_settings_local_json.md`.

## Git steps
1. `git checkout -b fix/harness-worktree-sandbox`
2. Create `scripts/setup-harness-worktree.sh`, `scripts/check-harness-worktree.sh` (both executable: `chmod +x`)
3. Update `AGENTS.md` with a short section
4. Update `.claude/settings.local.json` if it exists; if not, document in AGENTS.md how to add the hook
5. Add shell test script (optional if non-trivial to set up)
6. `npm test` — all green (new shell tests not required to be in vitest)
7. `git add scripts/ AGENTS.md .claude/settings.local.json`
8. `git commit -m "fix(harness): enforce dedicated worktree for orchestrator session"`
9. `git push origin fix/harness-worktree-sandbox`
10. `gh pr create --title "fix(harness): enforce dedicated worktree for orchestrator session" --body "$(printf '## Task\nOrchestrator session ran in main repo dir → branch drift observed 2026-04-20. Warn-only hook + setup script + docs.\n\n## Changes\n- scripts/setup-harness-worktree.sh — idempotent worktree creator\n- scripts/check-harness-worktree.sh — SessionStart warn-only hook\n- AGENTS.md — Orchestrator Worktree section\n- .claude/settings.local.json — hook wiring (if personal settings exist)\n\n## Plan reference\ndocs/tasks/fix-harness-worktree-sandbox.md')"`
11. Call task_complete with the PR URL.

If push/PR fails: task_complete with PUSH_FAILED: <error>.
