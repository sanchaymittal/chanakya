
# 🎭 chanakya

Multi-model agent orchestration. Right model, right task, right cost.

---

## Why

| Approach | Time | Cost |
|---|---|---|
| Single model (sequential) | ~240s | $2.50 |
| Multi-model (Chanakya) | ~28s | $0.18 |

~8× faster. ~90% cheaper.

---

## Prerequisites

Chanakya shells out to coding agent CLIs. Install at least one:

| Agent | Install | Probe |
|---|---|---|
| Gemini CLI | https://github.com/google-gemini/gemini-cli | `gemini --version` |
| Claude Code | https://claude.com/claude-code | `claude --version` |
| Antigravity (`ag`) | https://antigravity.dev | `ag run --help` |
| OpenCode | https://opencode.ai | `opencode --version` |

Runtime: Node.js ≥ 20. Git is required (runs operate in worktrees).

`--agent claude-code` is supported via stdio MCP transport (PR #128). The earlier upstream MCP init bug is bypassed by `subagent-mcp-stdio.js`.

## Install

```bash
npm install -g @sanchaymittal/chanakya
```

## Quick demo

```bash
chanakya run "add pagination to GET /api/posts"
```

```
Run: a1b2c3d4-...
  State:   completed
  Intent:  add pagination to GET /api/posts
  Tokens:  12,450 in / 1,832 out / 4,200 cached
  Diff:    +47 -3 lines
```

Parallel agents:

```bash
chanakya run-parallel \
  "add rate limiting to /api/auth" \
  "write tests for TokenService" \
  "update env var docs"
```

---

## Any coding agent can be the harness

Chanakya is symmetric: any supported coding agent can drive Chanakya as harness, and any supported coding agent can be dispatched as a sub-agent. Same engine, two doors — pick by *who is calling whom*.

| Agent        | Harness mode                  | Sub-agent mode | Adapter tier            | Install ref                                                 |
|--------------|-------------------------------|----------------|-------------------------|-------------------------------------------------------------|
| Claude Code  | host-MCP via stdio            | yes            | Phase 2 (planned)       | [`.claude-plugin/INSTALL.md`](./.claude-plugin/INSTALL.md)  |
| Gemini CLI   | host-MCP via stdio            | yes (default)  | **`cli` (P41-r4) + `sdk` (P41-r2)** | [`GEMINI.md`](./GEMINI.md)                                  |
| OpenCode     | host-MCP via stdio            | yes            | **`sdk` (P41-r3)**      | [`.opencode/INSTALL.md`](./.opencode/INSTALL.md)            |
| Antigravity  | host-MCP via stdio            | yes            | Phase 2 (planned)       | [`.ag/INSTALL.md`](./.ag/INSTALL.md)                        |
| Codex        | host-MCP via stdio            | not yet wired  | Phase 1 (next)          | [`.codex/INSTALL.md`](./.codex/INSTALL.md)                  |
| chanakya CLI | CLI-driver (the orchestrator) | n/a            | n/a                     | [Quick demo above](#quick-demo)                             |

**CLI-driver mode** — `chanakya run "intent"`. Chanakya itself is the harness; a sub-agent is auto-selected and runs in a worktree. Use this from a terminal, CI, or a script.

**Host-MCP mode** — `chanakya serve --stdio`. Register Chanakya as an MCP server inside Claude Code, Gemini, OpenCode, `ag run`, or Codex. The host agent then calls `start_run`, `spawn_agent`, and friends from inside its own session.

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

> Both surfaces share `dispatchOneTask()` in `src/core/`. Any feature on one surface lands on the other automatically. There are not two tools — there is one tool with two doors. Full per-host wiring: [docs/harness.md](./docs/harness.md).

---

## Smart agent selection

`chanakya run "..."` picks the agent + model for you via a weighted ensemble (`src/agents/scorers/`): seven composable scorers — `availability`, `quota`, `constraints`, `effort`, `bench`, `priority`, `cost` — combined into a weighted ParamScorer composition. Each scorer plugs into `src/agents/scorers/registry.ts` with its own weight. Inspect a decision without dispatching:

```bash
chanakya select --intent "refactor the payment module" --json
```

Override with `--agent <name>` and `--model <id>`. Full reference: [docs/tooling.md](./docs/tooling.md#model--agent-selection-decision-tree).

---

## Architecture

```
CLI
 └─► Orchestrator
       ├─► RunCoordinator
       │     ├─► Sandbox        — git worktree per task
       │     ├─► RunBus         — event pub/sub
       │     └─► TaskGraph      — DAG of tasks
       │
       └─► Harness
             ├─► agent.bootstrap()
             ├─► ChanakayMCPServer  — HTTP MCP (random port)
             └─► agent.start()     — spawns Gemini or Claude CLI
```

Agents run in isolated git worktrees. 13 sandboxed MCP tools per run. Token usage tracked.

---

## Commands

| Command | Description |
|---|---|
| `chanakya run <intent>` | Run one agent on an intent |
| `chanakya run-parallel [intents...]` | Run agents concurrently |
| `chanakya status [run-id]` | List runs or inspect one |
| `chanakya usage` | Interactive TUI — per-agent cascade cost breakdown |
| `chanakya usage --last 5` | Quick text summary of last 5 runs |
| `chanakya usage --json` | JSON dump of run usage for scripts |
| `chanakya tokens <run-id>` | Token breakdown per run |
| `chanakya replay <run-id>` | Raw event log for a run |
| `chanakya observe` | Ship events to Phoenix as OTel spans |
| `chanakya serve --stdio` | Start as MCP server |

---

## Contributing

```bash
git clone https://github.com/sanchaymittal/chanakya
npm install
npm run build
npm test
```

See [AGENTS.md](./AGENTS.md) for harness conventions.

---

## Observability

Ship any run to [Arize Phoenix](https://arize.com/phoenix) for tracing, eval, and cost analysis:

```bash
cd ops/phoenix && docker compose up -d
chanakya observe
```

See [docs/observability.md](./docs/observability.md) for full setup and cost tracking details.

---

## Docs

- [CLI Reference](./docs/cli.md)
- [Architecture](./docs/architecture.md)
- [MCP Server](./docs/mcp-server.md)
- [Observability](./docs/observability.md)
- [Adding an Agent](./docs/adding-an-agent.md)

---

ISC License
