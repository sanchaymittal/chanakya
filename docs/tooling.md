# Chanakya Tooling Guide

Single reference for what chanakya offers as a tool. Cross-links to deeper docs.

## Two entry points, one engine

| Entry point                  | Use when                                                                 |
|------------------------------|--------------------------------------------------------------------------|
| `chanakya run` (CLI)         | Human in terminal, CI/cron/scripting, no other coding-agent CLI present  |
| `chanakya serve --stdio` (MCP host) | Your harness is itself a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`, Codex) |

Both call the same dispatcher (`src/core/dispatch-one-task.ts` after Wave B). Any feature on one surface lands on the other automatically.

## CLI commands

Full reference: [`docs/cli.md`](./cli.md).

| Command                | Purpose                                                                |
|------------------------|------------------------------------------------------------------------|
| `run <intent>`         | Dispatch one agent on an intent. Auto-selects agent via decision tree. |
| `run-parallel [...]`   | Dispatch N agents concurrently (`Promise.allSettled`).                 |
| `resume <run-id>`      | Resume an interrupted run from its last persisted state.               |
| `status [run-id]`      | List runs or inspect one.                                              |
| `tokens <run-id>`      | Per-task token breakdown for one run.                                  |
| `usage [--last N]`     | Cost summary across recent runs (input/output/cached × pricing).       |
| `replay <run-id>`      | Raw event log for a run (chronological JSON lines).                    |
| `observe`              | Ship events to Arize Phoenix as OTel spans.                            |
| `bench {fetch,show,clear,categories,resolve}` | ZeroEval benchmark cache management.        |
| `select --intent <s>`  | Print the decision tree's chosen agent + model for an intent (no run). |
| `decisions {list,clear}` | Inspect or invalidate the 24h decision cache.                        |
| `agent <subcommand>`   | Inspect agent catalog and drop-in registry.                            |
| `threads`              | List thread (sub-agent) records for a run.                             |
| `list-models`          | Print catalog × drop-in resolved model list.                           |
| `serve --stdio`        | Run as MCP host server (no run; long-lived).                           |

## Model & agent selection (decision tree)

When you call `chanakya run "..."` (or `spawn_agent` via MCP) with `--agent auto` (the default), chanakya scores every available agent × model pair and picks the highest-scoring combination. Six scorers compose the decision:

| Scorer        | Source                                 | What it weights                                              |
|---------------|----------------------------------------|--------------------------------------------------------------|
| `effort`      | `src/agents/scorers/effort.ts`         | Token-budget tier: low / medium / high / xhigh / max.        |
| `bench`       | `src/agents/scorers/bench.ts`          | ZeroEval (llm-stats) benchmark scores per model × intent category. |
| `priority`    | `src/agents/scorers/priority.ts`       | User-supplied priority rules (price ceilings, modality, org filters, etc.). |
| `cost`        | `src/agents/scorers/cost.ts`           | Soft preference: cheaper $/M-token blended price ranks higher (normalised against the candidate set). |
| `quota`       | `src/agents/scorers/quota.ts`          | Marks an agent unavailable when its API quota is exhausted (e.g. Gemini free tier). |
| `availability`| `src/agents/scorers/availability.ts`   | Binary: agent CLI installed and probe-able on this machine.  |

`availability` and `quota` are **hard filters**; the other four are weighted soft scores summed by `selectModel()` (`src/agents/select.ts`). Default weights (overridable via `~/.chanakya/config.json` → `scorers.<name>.weight`): `effort=1`, `bench=2`, `priority=1.5`, `cost=1`.

Agent catalog: `src/agents/catalog.ts` (`AGENT_CATALOG`). Drop-in extensions: see [Agent registry drop-ins](#agent-registry-drop-ins) below.

**Default ladder** when `--agent auto` ties: Gemini (free tier) → Claude → Antigravity → OpenCode.

**Inspect a decision without running:**
```bash
chanakya select --intent "refactor the payment module" --effort medium --json
```
Prints the chosen agent + model + the score breakdown that produced it.

**Cache:** decisions are cached for 24h keyed by `(intent-hash, effort, priority, available-agents)`. Clear via `chanakya decisions clear` if you change agents.d configuration mid-day.

**Override:** pass `--agent <name>` (`gemini`, `claude-code`, `antigravity`, `opencode`) and optionally `--model <id>` to bypass the tree entirely.

**Per-task hints (right model, right task, right cost):** `chanakya run` accepts:

| Flag                  | Effect                                                                          |
|-----------------------|---------------------------------------------------------------------------------|
| `--effort <tier>`     | Drives the `effort` scorer (default `medium`).                                  |
| `--intent-category <c>` | Drives the `bench` scorer; one of `coding|reasoning|reviewing|text|image`.    |
| `--max-input-price <n>`  | Hard-filter via `priority` rules: skip models above `$<n>/M` input tokens.   |
| `--max-output-price <n>` | Same for output tokens.                                                      |

Harness planners can attach the same fields per subtask via `register_task({ spec: { …, effort, intentCategory, constraints, publishMode } })`. `publishMode` defaults to `none` for subtasks, so research/review fan-out stays ephemeral unless you explicitly request `pr`. The `dispatchOneTask()` layer then calls `selectModel({ intent: intentCategory, effort, constraints })` per attempt, and the resulting `(agent, model)` is emitted as a `task:decision` event (visible in `chanakya replay <run-id>`).

Full design: [`docs/superpowers/specs/2026-04-20-model-decision-tree-design.md`](./superpowers/specs/2026-04-20-model-decision-tree-design.md).

## Sub-agent adapters

Each sub-agent implements the `CodingAgent` interface (`src/agents/index.ts`):

```typescript
interface CodingAgent {
  name: string
  available(): Promise<boolean>
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
  wait?(proc: ChildProcess): Promise<{ exitCode: number | null }>
}
```

Shipped adapters:

| Adapter                              | Spawn command         | Token source                                |
|--------------------------------------|-----------------------|---------------------------------------------|
| `src/agents/gemini-agent.ts`         | `gemini --yolo`       | `~/.gemini/tmp/<run>/chats/*.json`           |
| `src/agents/claude-agent.ts`         | `claude` (stdio MCP)  | `~/.claude/projects/...`                    |
| `src/agents/antigravity-cli-agent.ts`| `ag run` (H2 ConnectRPC)| stderr OTel parse                         |
| `src/agents/opencode-agent.ts`       | `opencode run`        | event log parse                             |

Adding a new adapter: [`docs/adding-an-agent.md`](./adding-an-agent.md).

## Agent registry drop-ins

Without code changes, declare a new agent in `~/.chanakya/agents.d/<name>.json`:

```json
{
  "name": "my-coder",
  "command": ["mycoder", "run"],
  "models": ["mycoder-pro", "mycoder-mini"],
  "default_model": "mycoder-mini",
  "supports": ["impl", "review"],
  "probe": "mycoder --version"
}
```

Loaded by `src/agents/registry.ts` `loadDropIns()` on each run. Verify with `chanakya list-models` and `chanakya agent ls`.

## Harness symmetry

The same binary plays harness or sub-agent depending on who calls whom. A Claude Code session (harness) can call `chanakya.spawn_agent` to dispatch a Gemini sub-agent, which can in turn use `register_task` to create child threads handled by Antigravity. See [`docs/harness.md`](./harness.md) for the per-host install matrix.

## MCP tool reference

- **Host-facing tools** (consumed by your harness agent): `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`.
- **Agent-facing tools** (consumed by sub-agents inside their sandbox): file (`read_file`, `write_file`), shell (`run_command`), completion (`task_complete`, `task_failed`), DAG (`register_task`, `get_task_status`, `get_task_result`, `get_run_graph`), utility (`git_diff`, `session_read`, `graphify_query`, `report_tokens`).

Full schemas: [`docs/mcp-server.md`](./mcp-server.md).

## Observability

- `chanakya tokens <run-id>` — per-task breakdown.
- `chanakya usage [--last N]` — cost rollup with model pricing.
- `chanakya observe` — Phoenix OTel adapter; see [`docs/observability.md`](./observability.md).

## State machine

Runs progress through: `queued → planning → decomposed → scheduled → context_built → executing → reviewing → approved → merged → learning → completed` (`src/core/state-machine.ts`). On failure: any state → `failed`. `chanakya resume <run-id>` re-enters from the last persisted state.
