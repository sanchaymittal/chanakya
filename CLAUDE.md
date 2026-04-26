# Chanakya — Agent Instructions

## Project Overview

Chanakya is a multi-agent CLI orchestrator: you give it an intent, it dispatches coding agents
(Gemini, Claude, Antigravity, OpenCode) in isolated git worktrees, tracks progress in SQLite,
and surfaces a diff + status when done. The orchestrator session never touches source — it only
coordinates sub-agent runs via `chanakya run`.

## Agent Selection

Agent and model are auto-selected by scorers in `src/agents/scorers/`:

- **effort** (`effort.ts`) — maps token budget to low/medium/high/xhigh/max
- **bench** (`bench.ts`) — ZeroEval benchmark scores per model
- **priority** (`priority.ts`) — user-supplied priority flag (default medium)
- **quota** (`quota.ts`) — marks agents unavailable when quota exhausted
- **availability** (`availability.ts`) — binary available/unavailable per agent

Agent catalog lives in `src/agents/catalog.ts`. Registry (effort map, intent map, drop-in JSONs)
lives in `src/agents/registry.ts`. To add a new agent: add an entry to `AGENT_CATALOG` and
drop a JSON into `~/.chanakya/agents.d/`.

Default selection order: **Gemini** (free tier) → **Claude** → **Antigravity** → **OpenCode**.

## Quota / Fallback Ladder

Gemini free-tier exhausts silently. Symptoms: `partial/0 completed` in under 10 seconds.
Diagnosis: `gemini -p "hi" 2>&1 | grep quota`. When quota is out:

1. Pivot to `--agent claude-code` (Claude sub-agent via Agent tool, not `chanakya run`)
2. Or pivot to `--agent antigravity` (Antigravity sidecar, no quota concept)
3. Do not retry the same Gemini brief — pivot immediately.

## Skills Index

All skills live in `skills/`. Load them in the relevant agent session:

| Skill | Path | Purpose |
|-------|------|---------|
| `chanakya` | `skills/chanakya/SKILL.md` | Lean harness discipline — orchestrator delegates ALL impl to sub-agents |
| `session-handover` | `skills/session-handover/SKILL.md` | Update active phase file; exit if context > 60% |
| `spawn-agent` | `skills/spawn-agent.md` | Model catalog + how to dispatch a sub-agent run |
| `chanakya-usage` | `skills/chanakya-usage/SKILL.md` | Token burn / run cost queries |
| `model-router` | `skills/model-router.md` | Model routing rules and decision tree |

GEMINI.md uses `@./skills/...` syntax to auto-load skills into Gemini sessions.

## Worker Discipline

The orchestrator session **delegates**. It does not:
- read source files
- edit code inline
- debug implementation errors

When a worker brief fails, diagnose from `chanakya status <runId>` output and dispatch a new
corrective run. See `skills/chanakya/SKILL.md` for the full discipline contract. Commit-early
rule: every worker brief must include explicit git steps (checkout, add, commit, push, gh pr create)
or silent work loss occurs on partial exit.

## Orchestrator Worktree

The harness orchestrator session must run in the **dedicated harness worktree** at
`../chanakya-harness`, not in the main repo directory. Running in the main repo risks branch drift
when `git pull` or `gh pr merge` touches HEAD.

```bash
bash scripts/setup-harness-worktree.sh   # idempotent: creates ../chanakya-harness if absent
cd ../chanakya-harness                    # start your orchestrator session here
```

Add the following to `.claude/settings.local.json` (gitignored) for a warn-only session-start reminder:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "bash scripts/check-harness-worktree.sh" }] }
    ]
  }
}
```

Sub-agents (Gemini, Claude via Agent tool) isolate into `.chanakya/worktrees/` or
`.claude/worktrees/`. Only the orchestrator needs this convention.

## Session Start

Discover phases by scanning the `handover/` directory:

```bash
ls handover/phase-*.md | sort
```

Parse `phase:`, `status:`, and the title line from each file. Then:

1. List all phases with their status
2. One `active` phase → auto-load it
3. Multiple `active` phases → ask user which to load
4. No `active` phases → ask user for new phase name, auto-increment, create phase file
5. Phase file modified recently (`stat` mtime) → warn: "Phase N was modified recently — another session may be active."

After loading the phase file, read relevant memory files for full context.

## session-handover Skill

Skill at `skills/session-handover/SKILL.md`.

- Trigger: `/session-handover` in Claude Code
- Invoke after every PR merge to update the active phase file
- If context > 60%, update active phase file then exit — start a fresh session
- Stop hook auto-reminds at session end

## Local Dev

```bash
npm install          # install deps
npm run build        # compile TypeScript → dist/
npm test             # run vitest suite (currently ~147 tests)
npx chanakya run "add pagination to GET /api/posts"   # smoke test
```

State lives in `~/.chanakya/` (SQLite DB, model cache, quota cache, agents.d drop-ins).
Worktrees created per run at `.chanakya/worktrees/<runId>/`. Logs at `.chanakya/runs/<runId>/`.

Always run `npm run build` after adding or modifying CLI commands — `dist/` is not auto-rebuilt
and `npx chanakya` will silently use the old output.

## Production Usage

```bash
npm install -g @sanchaymittal/chanakya   # scoped: bare "chanakya" npm name is taken
chanakya run "your intent"
chanakya serve                           # MCP server mode (stdio transport)
chanakya status <runId>
chanakya usage --last 5
```

Environment variables for sub-agents: `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`,
`CHANAKYA_HOME` (default `~/.chanakya`), `CHANAKYA_AGENT` (override default agent).

For docs depth: see `docs/` (cli.md, architecture.md, mcp-server.md, observability.md) and
`skills/` for agent-specific behavior contracts.

## Knowledge Graph

This project has a graphify knowledge graph at `graphify-out/`.

- Before answering architecture or codebase questions, read `graphify-out/GRAPH_REPORT.md`
- If `graphify-out/wiki/index.md` exists, navigate it instead of reading raw files
- After modifying code files, run:
  ```bash
  python3 -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"
  ```
