# Agent registration redesign — dynamic models + user config

**Date:** 2026-04-20
**Status:** approved
**Motivation:** Adding opencode required edits to 6 source locations and hardcoded 35 model IDs into `src/agents/catalog.ts`. Fresh-setup users cannot add a sub-agent without forking + editing TypeScript + rebuilding. Model lists drift from reality. Need registration-as-config.

## Non-goals

- Rewriting existing built-in adapters (gemini / claude-code / antigravity / opencode keep their dedicated adapter files)
- Removing the hard-coded fallback — core agents stay in source as defaults
- Changing the `CodingAgent` interface shape
- Multi-MCP-transport abstraction (stdio vs http) — defer

## Architecture — 3 layers

### Layer 1 — Dynamic model list (PR A)

**Problem:** Static `models: [...]` arrays in `AGENT_CATALOG` drift from reality; 35 model IDs hardcoded for opencode.

**Fix:**
- `AgentEntry.models` becomes **optional** (undefined = pull dynamically)
- New function `getModelsForAgent(name: AgentName): Promise<ModelEntry[]>`
  - If entry has static `models`, return them (backcompat)
  - Else: run `entry.listModels` command, parse stdout lines as `{ id: line, description: '' }`
  - Cache to `~/.chanakya/cache/<name>-models.json` with `{ fetchedAt: ISO, models: [...] }`
  - TTL: 24h. Stale cache returned if fetch fails (graceful degrade)
- Remove the hardcoded 35 opencode models. `models` field for opencode becomes undefined.
- New CLI: `chanakya agent refresh <name>` — force-invalidate cache, re-pull.
- `chanakya list` uses `getModelsForAgent`; `agent probe <name>` unchanged.

**Files touched:** `src/agents/catalog.ts`, `src/agents/models-cache.ts` (new), `src/cli/list.ts`, `src/cli/agent.ts` (new `refresh` subcmd), `tests/unit/models-cache.test.ts` (new).

### Layer 2 — User-registered agents via config (PR B, after A merges)

**Problem:** Adding a new agent requires forking + editing 6 TS files.

**Fix:**
- New file `~/.chanakya/agents.json` — schema:
  ```json
  {
    "agents": [
      {
        "name": "my-agent",
        "cli": "mycli",
        "defaultModel": "mycli/default",
        "spawnTemplate": ["run", "-m", "{model}", "--dir", "{workdir}", "--format", "json", "{prompt}"],
        "bootstrap": {
          "configPath": ".myagent/config.json",
          "mcpKey": "mcpServers.chanakya",
          "mcpValue": { "httpUrl": "{mcpUrl}/mcp", "trust": true }
        },
        "rulesFile": "MYAGENT.md",
        "checkAvailable": "which mycli",
        "listModels": "mycli models",
        "oneShot": true,
        "checkQuota": null
      }
    ]
  }
  ```
- New `CliAgent` class (`src/agents/cli-agent.ts`) implements `CodingAgent` by interpreting a config object. Token substitution: `{model}`, `{workdir}`, `{prompt}`, `{sessionId}`, `{mcpUrl}`.
- Startup: merge `AGENT_CATALOG` (built-ins) + `loadUserAgents()` (from `~/.chanakya/agents.json`). User names override built-ins on collision.
- New CLI: `chanakya agent add` — interactive prompt that writes the config entry.
- `selectAgent()` factory handles both: built-ins via `_makeAgent`, custom via `new CliAgent(config)`.

**Files touched:** `src/agents/cli-agent.ts` (new), `src/agents/user-catalog.ts` (new), `src/agents/catalog.ts` (merge logic), `src/cli/agent.ts` (add `add` subcmd), `tests/unit/cli-agent.test.ts` (new).

### Layer 3 — Adding-an-agent docs (PR C, parallel with A)

**Problem:** No documentation for what a CLI must support to be a chanakya sub-agent.

**Fix:** New `docs/adding-an-agent.md` covering:
- Minimum CLI requirements (non-interactive, prompt-as-arg/stdin, workdir flag, MCP or one-shot)
- Optional: `--format json`, `--model`, permission bypass flags
- Config-file registration walkthrough (once Layer 2 ships)
- Examples: writing a minimal config for a new CLI
- Testing your integration: availability probe, smoke run, tool events

**Files touched:** `docs/adding-an-agent.md` (new), README link, `docs/architecture.md` link.

## Minimum requirements (normative)

A CLI qualifies as a chanakya sub-agent if it supports:

1. **Non-interactive invocation:** accepts a prompt and exits without user input
2. **Working directory:** respects a `--dir` / `--cwd` flag OR the process CWD
3. **One of:**
   - **MCP client:** can be configured to connect to a provided MCP HTTP URL and call `task_complete` tool
   - **One-shot exit:** runs to completion and exits cleanly; harness treats process exit as success (via `isOneShot() = true`)
4. **Either a model flag** (`--model`, `-m`) or a fixed default model

Nice-to-have (improves observability but not required):
- `--format json` structured event stream
- Token usage reporting (stderr or log file)
- Permission-bypass flag for automated runs

## Fresh-setup flow (post Layer 2)

```
1. brew install xyz                              # or npm i -g xyz
2. chanakya agent add                            # interactive — prompts: name, cli, spawn template, MCP config path
3. chanakya agent refresh <name>                 # pull model list
4. chanakya run --agent xyz "<prompt>"           # use it
```

No fork. No TS edit. No rebuild.

## Rollout order

1. **PR A** first — dynamic models. Biggest immediate payoff. Unblocks catalog drift.
2. **PR C** in parallel with A — docs are independent.
3. **PR B** after A merges — uses the same cache + catalog pattern established in A.
4. Eventually: migrate opencode from dedicated adapter to a config entry as a dogfooding exercise (separate follow-up, not in this spec).

## Acceptance per PR

**PR A:**
- `chanakya list` shows opencode models pulled from `opencode models` at runtime
- `src/agents/catalog.ts` opencode entry has no static `models` array
- `~/.chanakya/cache/opencode-models.json` created after first call, reused within 24h
- `chanakya agent refresh opencode` wipes cache and re-pulls
- Existing tests pass; new cache tests pass

**PR B:**
- Drop a valid `~/.chanakya/agents.json` → `chanakya list` shows the new agent
- `chanakya run --agent <custom-name>` spawns the configured CLI correctly
- `chanakya agent add` writes a valid config file
- Round-trip: add → list → run → works

**PR C:**
- `docs/adding-an-agent.md` exists, linked from README and architecture doc
- Covers minimum requirements and config-file registration
- Includes at least one worked example
