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

**Adapter tier (P41-r3, opt-in):** pass `--adapter-tier=sdk` to route a supported agent through
an in-process SDK adapter (`src/agents/adapters/`) instead of the subprocess CLI wrap. OpenCode
is the first adapter implementation. Default tier is `cli` (subprocess wrap).

## Quota / Fallback Ladder

Gemini free-tier exhausts silently. Symptoms: `partial/0 completed` in under 10 seconds.
Diagnosis: `gemini -p "hi" 2>&1 | grep quota`. When quota is out:

1. Pivot to `--agent claude-code` (Claude sub-agent via Agent tool, not `chanakya run`)
2. Or pivot to `--agent antigravity` (Antigravity sidecar, no quota concept)
3. Do not retry the same Gemini brief — pivot immediately.

## Skills Index

`chanakya` skill (lean harness discipline) is **DECOMMISSIONED**. Active product is `cnk/`.
Dispatch via `mcp__cnk__dispatch` (programmatic) — no orchestrator wrapper, no spawn-agent catalog.
Legacy skill files retained at `skills/{chanakya,chanakya-usage,spawn-agent.md}` for history;
symlinks in `.claude/skills/` removed so Skill tool no longer surfaces them.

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

## gstack

Use the `/browse` skill from gstack for all web browsing. Never use `mcp__claude-in-chrome__*` tools.

Install (one-time, per machine):

```bash
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack
cd ~/.claude/skills/gstack && ./setup
```

Available gstack skills:
`/office-hours`, `/plan-ceo-review`, `/plan-eng-review`, `/plan-design-review`,
`/design-consultation`, `/design-shotgun`, `/design-html`, `/review`, `/ship`,
`/land-and-deploy`, `/canary`, `/benchmark`, `/browse`, `/connect-chrome`,
`/qa`, `/qa-only`, `/design-review`, `/setup-browser-cookies`, `/setup-deploy`,
`/setup-gbrain`, `/retro`, `/investigate`, `/document-release`, `/codex`,
`/cso`, `/autoplan`, `/plan-devex-review`, `/devex-review`, `/careful`,
`/freeze`, `/guard`, `/unfreeze`, `/gstack-upgrade`, `/learn`
