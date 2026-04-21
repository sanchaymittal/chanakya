# PR A — Dynamic model list

Spec: `docs/superpowers/specs/2026-04-20-agent-registration-redesign.md` (Layer 1 section)

## What to build

Replace static `models: [...]` in `AGENT_CATALOG` with on-demand, cached, `listModels`-driven fetches. Remove the 35 hardcoded opencode model IDs.

## Files

1. **New** `src/agents/models-cache.ts`:
   - `getModelsForAgent(name): Promise<ModelEntry[]>`
   - Cache path: `~/.chanakya/cache/<name>-models.json` with `{ fetchedAt, models }`
   - TTL: 24h (configurable const). Stale cache served if fetch fails.
   - Fetch: execFile `entry.cli`, args parsed from `entry.listModels` (split on space), parse stdout lines as `{ id: trimmed_line, description: '' }`
   - Skip empty lines, lines starting with non-word char (filter noise)
   - `refreshModels(name): Promise<ModelEntry[]>` — delete cache then `getModelsForAgent`

2. **Modify** `src/agents/catalog.ts`:
   - Change `AgentEntry.models` type to `ModelEntry[] | undefined` (optional)
   - opencode entry: delete the `models: [...]` field entirely (now pulled dynamically)
   - Built-in entries (gemini/claude/antigravity): leave their `models` field in place — those lists are curated/meaningful, not just CLI dumps. Backcompat.

3. **Modify** `src/cli/list.ts`:
   - For each catalog entry: if `entry.models` defined, use it; else `await getModelsForAgent(entry.name)`.
   - Keep the existing table format.

4. **Modify or extend** `src/cli/agent.ts`:
   - Add `refresh <name>` subcommand → `refreshModels(name)` → print count of models fetched

5. **New** `tests/unit/models-cache.test.ts`:
   - Fresh fetch writes cache file
   - Cache within TTL returns without spawning CLI
   - TTL expired re-fetches
   - Fetch failure with stale cache returns cached models
   - `refreshModels` wipes cache

6. **Update** `tests/unit/catalog.test.ts`:
   - If any test asserts opencode has N models, update to check `models === undefined`

## Constraints

- IMPORTANT: Shell tool is MCP `run_bash`, NOT `run_shell_command`.
- Follow existing test mock patterns. Per memory: `vi.spyOn` unreliable on Node built-ins in ESM vitest — use `vi.mock` factories.
- Keep diffs surgical. No refactor of unrelated code.

## Branch & PR

- Branch: `feat/agent-dynamic-models`
- Commit: `feat(agents): pull model lists dynamically via listModels with cache`
- PR title: same
- PR body: reference spec, summarize before/after (opencode 35 hardcoded → dynamic)

## Verify before push

- `npm run build` — no TS errors
- `node dist/cli/index.js list | grep -c opencode` — still shows opencode rows (pulled dynamically)
- `node dist/cli/index.js agent refresh opencode` — prints count
- `npm test` — existing suite + new cache tests pass (it's OK if pre-existing unrelated failures remain; do not touch them)

## Finish

After push + PR create, call `task_complete("<PR URL>")`.
If blocked, draft PR + `task_complete("BLOCKED: <reason>")`.
