# Use any agent as the harness

Chanakya is symmetric: the same binary plays *harness* (orchestrator, dispatches sub-agents) or *sub-agent* (does one task in a sandbox) depending on who calls whom.

> **Two surfaces, one engine.** `chanakya run` (CLI) and `chanakya serve --stdio` (MCP) are both thin shells over `dispatchOneTask()` in `src/core/`. Pick by who is the harness:
>
> - **CLI** — you (or CI / a script) are the harness.
> - **MCP** — another coding-agent CLI is the harness.
>
> The engine is the same. Don't think of them as two tools.

## Capability matrix

| Agent        | Harness mode                | Sub-agent mode | Install ref                           |
|--------------|-----------------------------|----------------|---------------------------------------|
| Claude Code  | host-MCP via stdio          | yes            | [`.claude-plugin/INSTALL.md`](../.claude-plugin/INSTALL.md) |
| Gemini CLI   | host-MCP via stdio          | yes (default)  | [`GEMINI.md`](../GEMINI.md)           |
| OpenCode     | host-MCP via stdio          | yes            | [`.opencode/INSTALL.md`](../.opencode/INSTALL.md) |
| Antigravity  | host-MCP via stdio          | yes            | [`.ag/INSTALL.md`](../.ag/INSTALL.md) |
| Codex        | host-MCP via stdio          | not yet wired  | [`.codex/INSTALL.md`](../.codex/INSTALL.md) |
| chanakya CLI | CLI-driver (the orchestrator) | n/a          | [README quick demo](../README.md)     |

## Sub-agent adapters

Each sub-agent is a `CodingAgent` implementation in `src/agents/`:

- `gemini-agent.ts` — spawns `gemini --yolo --output-format stream-json`. **P41-r4 shipped:** stdout JSONL events (INIT/MESSAGE/TOOL_USE/TOOL_RESULT/ERROR/RESULT) parsed via `runtime/gemini-stream-json-parser.ts` and routed through `session.append()` as structured `tool_call`/`tool_result`/`task_complete` events. Token usage now reads from `RESULT.stats` first; falls back to `~/.gemini/tmp/<runId>/chats/*.json` when stream-json absent.
- `claude-agent.ts` — spawns `claude` via stdio MCP
- `antigravity-cli-agent.ts` — spawns `ag run` via H2 ConnectRPC
- `opencode-agent.ts` — spawns `opencode run`

Adding a new one: see [`docs/adding-an-agent.md`](./adding-an-agent.md).

## Adapter tier (P41 — opt-in)

When `chanakya run --adapter-tier=sdk` is set, supported agents dispatch through
in-process adapters in `src/agents/adapters/` instead of subprocess CLI wraps.
Adapters implement `AgentAdapter` (`src/agents/adapter.ts`) and yield a typed
`AgentEvent` stream (thoughts, tool calls, tool results, usage, done, error) to
the orchestrator, replacing the legacy stdio scrape + JSONL polling.

| Agent | Adapter | Status |
|-------|---------|--------|
| opencode | `OpencodeAgentAdapter` | Phase 1 (P41-r3) |
| codex | `CodexAgentAdapter` | Phase 1 (P41-r5) ✓ |
| gemini | `GeminiAgentAdapter` | Phase 1 (P41-r2) ✓ — cli (P41-r4) + sdk (P41-r2) |
| antigravity | `AntigravityAgentAdapter` | Phase 1 (P41-r6) ✓ — **Tier B-minus** (non-streaming, best-effort cancel) |
| claude-code | `ClaudeSdkAdapter` | Phase 2 |

**AG Tier B-minus caveats:** Unlike Codex/OpenCode/Gemini Track 2, AG's `runAgent` returns a single `Promise<{done}>` rather than an event stream. The adapter facades this via a queue + custom logger interception, which means events arrive when ag-cli's per-turn logger.write fires — typically after each turn completes, not mid-turn. Cancellation throws from the intercepted logger; the in-flight H2 call to the sidecar still runs to completion. For full streaming support, we'd need to vendor a ConnectRPC client directly against `exa.language_server_pb.LanguageServerService` (Phase 4 candidate).

`cli` (subprocess wrap) remains the default tier. `sdk` is opt-in while adapters
are in Phase 1 validation.

See [`docs/architecture.md`](./architecture.md#adapter-tier-p41-opt-in) for the
`AgentAdapter` interface and the implementation plan at
[`docs/p41-arch/03-opencode-adapter-plan.md`](./p41-arch/03-opencode-adapter-plan.md).

## Harness modes

### CLI-driver
`chanakya run "intent"` — chanakya itself is the harness. Sub-agent auto-selected by `selectAgent()` (effort × bench × priority × quota × availability scorers in `src/agents/scorers/`).

### Host-MCP
`chanakya serve --stdio` — exposes `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status` over MCP stdio. Any MCP-capable coding agent registers chanakya as an MCP server and orchestrates from inside its own session.

Tool reference: [`docs/mcp-server.md`](./mcp-server.md).
