# Task: add opencode sub-agent

Spec: `docs/superpowers/specs/2026-04-20-opencode-subagent-design.md` — read it first.

## What to build

Add opencode as a fourth peer sub-agent alongside gemini, claude-code, antigravity. The harness decides routing at runtime.

## Files to create/modify

1. **Create** `src/agents/opencode-agent.ts` — `OpencodeAgent implements CodingAgent`. Mirror `src/agents/gemini-agent.ts` structure:
   - `available()` — `which opencode`
   - `bootstrap(sandboxRoot)` — write opencode project config with `chanakya` MCP entry pointing to the MCP URL passed later to `start()`. Research the exact config format:
     - Run `opencode mcp add --help` and `opencode --help` for hints.
     - Check `~/.config/opencode/opencode.json` if exists (reference for global config schema).
     - opencode docs: https://opencode.ai/docs/ (config, mcp).
     - If opencode accepts `--mcp-config <path>` or project-local `opencode.json` / `.opencode/opencode.json` — use that.
     - If opencode supports a project rules file (AGENTS.md / OPENCODE.md) — write the same bootstrap rules as `AGENT_BOOTSTRAP_RULES` from `src/agents/bootstrap-content.ts`.
   - `start(sessionId, mcpUrl, intent, workdir?)` — spawn `opencode run --model <this.model> --dir <workdir> --format json --dangerously-skip-permissions "<prompt>"`. Prompt text mirrors the Gemini adapter's prompt.
   - `isOneShot()` — test whether `opencode run` calls MCP `task_complete` reliably. If unsure, default to `true` (safer — treats process exit as success) and leave a one-line comment explaining the choice.

2. **Modify** `src/agents/catalog.ts`:
   - Add `'opencode'` to `AgentName` union
   - Import `OpencodeAgent`
   - Add catalog entry (see spec for exact object)
   - Add `case 'opencode': return new OpencodeAgent(model)` in `_makeAgent()`

3. **Create** `tests/unit/agents/opencode-agent.test.ts` — mirror `tests/unit/agents/gemini-agent.test.ts`. Cover: available, bootstrap writes expected files, start spawns with correct args, factory returns `OpencodeAgent`.

4. **Update** `skills/spawn-agent.md` (or wherever the canonical model catalog lives) — add opencode section with same format as existing agents.

5. **Update** `src/agents/index.ts` if it exports adapter classes (check).

## Verification

- `npm run build` — must succeed
- `npm test` — all existing tests still pass, new tests pass
- `node dist/cli/index.js agents list` — includes opencode when `which opencode` resolves
- Smoke test: `node dist/cli/index.js run "write the word 'ok' to /tmp/opencode-smoke.txt then call task_complete(\"done\")" --agent opencode` — should produce the file. If opencode cannot reach MCP, document the failure in the PR description as a known limitation (like Claude adapter has).

## Branch and PR

- Branch: `feat/opencode-agent`
- Commit: `feat(agents): add opencode as sub-agent`
- PR title: `feat(agents): add opencode as sub-agent`
- PR body:
  ```
  ## Task
  Add opencode as a fourth peer sub-agent (gemini, claude-code, antigravity, opencode).

  ## Changes
  - New OpencodeAgent adapter (src/agents/opencode-agent.ts)
  - Catalog + factory entry
  - Unit tests
  - spawn-agent skill catalog update

  ## Spec reference
  docs/superpowers/specs/2026-04-20-opencode-subagent-design.md
  ```

## Finish

After push + PR create, call `task_complete("<PR URL>")`.
If anything blocks (MCP config unclear, tests fail), still push + open a draft PR and call `task_complete("BLOCKED: <reason> — PR: <url>")` so the harness can follow up.
