# Phase 41 — CLI Wrap vs SDK Analysis

**Status:** Architecture analysis, pre-decision.
**Scope:** ONE issue — chanakya wraps coding-agent CLIs as opaque subprocesses.
**Owner:** sanchaymittal
**Date:** 2026-05-01

## TL;DR

Chanakya's USP is **dual agnosticism — coding-agent and model** — driven by the user's real goal: **utilize quotas across multiple owned subscriptions (Antigravity, Codex, Claude, Gemini, OpenCode) and pick the best agent + model for the intended task.** Current implementation wraps each agent as an opaque CLI subprocess. This was correct in 2024 (no SDKs existed) but is wrong in 2026: **all five P41 target agents are programmatically accessible** (Claude / Codex / Gemini ship first-party SDKs; OpenCode exposes HTTP+OpenAPI; Antigravity is reachable in-process via your own `@sanchaymittal/antigravity-cli` module). Sticking with universal CLI wrap pays an opacity tax that costs us 47 of 71 documented failures, blocks fine-grained model selection within an agent, and hides quota state from the orchestrator. Aider is **out of scope for P41** (user direction).

Recommendation: hybrid adapter — SDK tier for agents that ship one (Claude / Codex / Gemini / OpenCode), in-process module tier for Antigravity (your `@sanchaymittal/antigravity-cli` is already a 1512-LOC JS SDK with `runAgent`, `snapshotUsage`, RPC primitives). Aider is **out of scope for P41**. **All five target agents are programmatically accessible** — the orchestrator no longer needs an opaque CLI-wrap path. Keep the agent-agnostic USP via a single `AgentAdapter` interface; pick the implementation per backend. Add a `model` parameter to the interface so the same scorer ensemble that picks the agent can also pick the model. Concrete plan: `docs/p41-arch/02-differentiation-plan.md`.

---

## 1. Problem statement

The user's stated value proposition: *"intention is to be able to use the quota I have present via different coding agents and choose best possible for intended task. So it's both coding-agent agnostic and model agnostic."*

Three-sided agnosticism:
- **Harness side**: chanakya can be invoked as MCP from any host coding agent (`spawn_agent` tool — already works).
- **Sub-agent side**: chanakya can dispatch work to any registered coding agent (currently CLI-wrap only).
- **Model side**: within a coding agent, chanakya should select the best model (Sonnet vs Haiku vs Opus inside Claude Code; GPT-5 vs GPT-4.1 inside Codex; Pro vs Flash vs Lite inside Gemini).

Two driving goals behind the dual agnosticism:

1. **Quota utilization** — the user pays for Claude Pro, ChatGPT Pro, Gemini Pro, Antigravity desktop. Each has independent daily/monthly quotas. A correct orchestrator routes a dispatch to whichever agent currently has quota headroom AND is well-suited to the task, instead of failing because the default agent's quota happens to be exhausted.
2. **Best-agent-for-task** — different coding agents have different strengths (Claude long-context refactoring, Codex tight code generation, Gemini fast diff edits, Antigravity browser-aware). The orchestrator should match intent to capability, not pick a single default.

The sub-agent side is what produces the failures. Each of the four supported CLIs has its own:
- prompt convention (`GEMINI.md`, `CLAUDE.md`, `AGENTS.md`, `opencode.json`)
- tool surface (Gemini lacks `run_shell_command` in 3.x preview; AG has no MCP token reporting; Claude has its own MCP servers)
- termination semantics (one-shot exit vs streaming JSONL vs `task_complete` MCP call)
- failure modes (silent quota, idle hang, empty `task_complete`, sidecar disconnect)

Chanakya cannot observe any of these from outside the subprocess except via stdio scrape, JSONL polling, and post-hoc git inspection.

## 2. Empirical failure data

71 documented failures in `~/.claude/projects/.../memory/feedback_*.md`, classified into 10 architectural classes. Top five (47/71 = 66%) are all downstream of CLI opacity:

| Class | Count | Architectural seam |
|-------|-------|--------------------|
| Brief engineering fragility | 11 | Brief is the only steering knob; prose-as-config is unenforceable from outside the process |
| Tracking gaps | 11 | Loop opacity → stdio/JSONL polling, regex hunt for PR URLs |
| Quota / availability silent failure | 10 | CLI exits without proper signal; empty `task_complete` trusted as success |
| CLI subprocess opacity | 8 | Cannot inspect ReAct mid-flight |
| State / race issues | 7 | Multiple subprocesses fight over shared SQLite, main repo HEAD |

Class 4 (PR-creation coupling, 6 failures) is also subprocess-induced: forced PR is the only durable signal across the process boundary, so chanakya commits + pushes + creates a PR even for tasks that don't need one.

## 3. The 2026 SDK landscape

| Agent | SDK status | Package / surface |
|-------|------------|-------------------|
| **Claude Code** | First-party SDK | `@anthropic-ai/claude-agent-sdk` (TS), `claude-agent-sdk` (Py). Same engine as the CLI; bundles native binary as optional dep. Streamed-message generator pattern. |
| **Codex** | First-party SDK | `@openai/codex-sdk@0.128.0` shipped (P41-r5); spawn-based wrapper over codex CLI binary, emits typed `ThreadEvent` stream. `CodexAgentAdapter` in `src/agents/adapters/codex.ts`. |
| **Gemini CLI** | Structured CLI output (Track 1 shipped P41-r4) + First-party SDK (unpublished, Track 2 deferred) | Track 1: `gemini --output-format stream-json` emits typed JSONL (INIT/MESSAGE/TOOL_USE/TOOL_RESULT/ERROR/RESULT) — wired into chanakya via `runtime/gemini-stream-json-parser.ts`. Track 2: `@google/gemini-cli-sdk` is 404 on npm; `@google/gemini-cli-core@nightly` direct `Config` instantiation works (mcpEnabled defaults true; SDK wrapper hardcoded false). |
| **OpenCode** | HTTP server + generated SDK | `opencode serve` exposes OpenAPI 3.1 at `/doc`. Generated TS SDK at `packages/sdk/js/`. Auth via `OPENCODE_SERVER_PASSWORD`. |
| **Antigravity** | In-process module via your own fork | `@sanchaymittal/antigravity-cli` v0.1.1 — 1512-LOC JS SDK exporting `runAgent` (agent loop), `discoverSidecar` (find AG.app sidecar), `makeH2JsonCall` (ConnectRPC client), `snapshotUsage`/`diffUsage`/`persistRunUsage`/`loadHistory` (quota tracking), `MODEL_MAP`/`resolveModel`. Two paths: full Cascade RPC (browser, brain, code_tracker, annotations) or raw `GetModelResponse` for pure LLM inference. Multi-model gateway: 1 AG quota → 6 models (gemini-3-flash, gemini-3.1-pro-high/low, claude-sonnet-4-6, claude-opus-4-6-thinking, gpt-oss-120b). |
| ~~Aider~~ | **Out of scope for P41** | User direction 2026-05-01. |

Sources:
- https://code.claude.com/docs/en/agent-sdk/overview
- https://github.com/openai/codex/tree/main/sdk
- https://www.npmjs.com/package/@openai/codex-sdk
- https://opencode.ai/docs/server/
- https://aider.chat/docs/scripting.html
- https://github.com/Kanezal/antigravity-sdk

**Key shape difference**: Claude / Codex / Gemini SDKs all use a **streamed-message generator** (`for await (const message of query(...))`). OpenCode uses HTTP + OpenAPI. Aider is synchronous in-process Python. Antigravity is opaque RPC.

This is a category change. The "wrap CLI as subprocess" abstraction was the only option when chanakya was designed; today it's the worst option for 4/6 agents.

## 4. Comparable architectures

| Project | Loop owner | Provider abstraction | Sub-agent | PR coupling |
|---------|-----------|----------------------|-----------|-------------|
| **Aider** | own Python while-loop | LiteLLM (LLM layer) | recursive `Coder.create()` in-process | local commits only, no push/PR |
| **OpenCode** | Vercel AI SDK | SDK adapter (LLM layer) | child session in same server (`task` tool) | none |
| **Claude Code subagents** | spawned subagent owns own ReAct | n/a (single provider) | `subagent_type` config + tool whitelist + optional worktree | none |
| **chanakya (current)** | each CLI owns its own loop, opaquely | wraps whole CLI binary | `chanakya run` subprocess fan-out | **forced PR per dispatch** |

All three comparators keep the loop in-process and absorb retries inside it. Chanakya is the only design that treats the agent loop as a black box and tries to recover failures across the process boundary (salvage cascade, implicit-complete, fallback ladder). Each recovery mechanism has a documented failure mode (4 destructive PRs, false-positive successes, garbage `chanakya: root` PRs).

**None of these comparators solve coding-agent agnosticism**. Aider/OpenCode abstract the LLM layer (LiteLLM / Vercel SDK), not the coding-agent layer. Claude Code subagents are single-provider. Chanakya is filling a real gap — but the implementation choice (CLI wrap) is now suboptimal because the gap can be filled with SDKs for 4/6 agents.

## 5. In-process patterns worth porting (architectural inspiration from Aider)

Aider is **out of P41 scope** as a target adapter, but its in-process design solves problems chanakya inherited from CLI-wrap. These are pattern lessons applied across our SDK / module adapters, not an Aider integration.

### 5.1 Reflection loop (`run_one`, ~base_coder.py:1758)

```python
while message:
    self.reflected_message = None
    list(self.send_message(message))
    if not self.reflected_message:
        break
    if self.num_reflections >= self.max_reflections:
        return
    self.num_reflections += 1
    message = self.reflected_message
```

`reflected_message` is set when lint or test failures happen (~base_coder.py:2234). The error becomes the next user message; capped by `max_reflections`. This is auto-fix-from-feedback inside a single conversation, no fallback ladder, no fresh sandbox.

Chanakya equivalent: instead of failing → excluding agent → spinning up a fresh sandbox with the next agent in the cascade, run the test/build inside the same conversation and feed the error back as a follow-up turn. Eliminates classes 7 (cascade tax) and 8 (sub-agent context loss) for SDK-tier agents. CLI-tier agents can do this via stdio if the CLI supports continuation; otherwise they keep current behavior.

### 5.2 ChatSummary with weak model

Summarizer in `__init__`: `ChatSummary([self.main_model.weak_model, self.main_model], ...)`. Weak model first, falls back to main. `ContextWindowExceededError` triggers `exhausted=True; break` — overflow during a turn bails; recovery requires re-init which re-summarizes.

Chanakya equivalent: when context overflows in long-running tasks, summarize via cheap model (Haiku) instead of restarting. Currently we don't have this — context overflow → idle timeout → salvage. Probable cause of several documented "Prompt too long" failures.

### 5.3 Shared cleaned history on coder swap (`Coder.create`, ~base_coder.py:168)

When edit format changes (architect → editor), a new `Coder` instance gets the previous `done_messages` and `cur_messages` by reference, with assistant turns filtered to prevent format mismatch.

Chanakya equivalent: when fallback-cascading from one agent to another, transfer the previous attempt's tool-call history (cleaned) instead of re-prompting from scratch. Can't be done with current CLI wrap because we don't see the history. Becomes possible with SDK adapters.

### 5.4 Retry-in-loop with exponential backoff

`send_message` wraps `self.send(...)` in `while True`. Catches `litellm_ex.exceptions_tuple()`. Distinguishes errors via `litellm_ex.get_ex_info(err)` returning `name` and `retry`. Special-cases `ContextWindowExceededError`. Backoff: `retry_delay *= 2`, capped by `RETRY_TIMEOUT`.

Chanakya equivalent: today retry = full new subprocess = full new sandbox = full new prompt. Aider retries inside the same loop with the same context. We can adopt this for SDK-tier agents trivially; for CLI-tier we'd need to negotiate continuation per-CLI which most don't support cleanly.

## 6. Proposed architecture: hybrid adapter

A single `AgentAdapter` interface, three implementations:

```ts
interface AgentAdapter {
  name: string
  /** Models this adapter can drive. SDK tier exposes a real list; CLI tier may report a single hardcoded model. */
  supportedModels(): readonly ModelId[]
  /** Quota state for this agent. SDK tier reads from API responses; CLI tier infers from probe / silent-exit heuristics. */
  quota(): Promise<QuotaState>  // { remaining: number | 'unknown', resetAt?: Date, healthy: boolean }
  start(opts: {
    intent: string
    model: ModelId          // selected by orchestrator scorers, not adapter
    sandbox: Sandbox
    mcp: MCPServer
    tools?: ToolWhitelist   // SDK tier honors per-dispatch; CLI tier may ignore
  }): AsyncIterable<AgentEvent>
  // AgentEvent = { type: 'thought' | 'tool_call' | 'tool_result' | 'message' | 'usage' | 'done' | 'error', ... }
  cancel(): Promise<void>
  resume?(history: AgentEvent[], message: string): AsyncIterable<AgentEvent>  // SDK-tier only
}
```

Model selection is now an interface concern, not buried inside a per-CLI bootstrap config. The same scorer ensemble (`effort`, `bench`, `priority`, `quota`, `availability`, `cost`, `constraints` in `src/agents/scorers/`) can score `(agent, model)` tuples instead of agents alone.

| Tier | Adapter | Backends | Observability |
|------|---------|----------|---------------|
| **A: SDK** | `SdkAgentAdapter` | Claude Agent SDK, Codex SDK, Gemini CLI SDK | full ReAct stream — every thought, tool call, tool result observable in-process |
| **B: HTTP server** | `HttpServerAgentAdapter` | OpenCode (`opencode serve`) | full event stream over WebSocket / SSE |
| **B: in-process module** | `ModuleAgentAdapter` | Antigravity (via `@sanchaymittal/antigravity-cli` `runAgent` + `sidecar/usage`) | full ReAct stream from Cascade RPC; quota observable via `snapshotUsage`/`diffUsage` |
| ~~C: CLI wrap~~ | — | none in P41 scope | not needed — all five target agents covered by A or B |

Same `AgentAdapter` interface; pick implementation per backend. The agent-agnostic USP is preserved at the orchestrator level: the harness still says "dispatch this intent" without caring which tier.

### 6.1 What this fixes

- **Classes 1 (opacity), 9 (tracking gaps)**: tier A and B see every tool call. ~19 failures gone.
- **Class 2 (silent quota)**: SDKs surface structured errors; no more empty `task_complete` mistaken for success. ~10 failures reduced.
- **Class 3 (brief fragility)**: SDK adapters can enforce tool whitelists per dispatch (Claude Agent SDK supports this). Workers can no longer reach off-scope files because they don't have the tool. ~11 failures reduced.
- **Class 5 (state/race)**: in-process loop eliminates most concurrent-subprocess races. ~7 failures reduced.
- **Class 7 (cascade tax)**: retry-in-loop replaces cross-CLI cascade for tier A. ~3 failures gone.
- **Class 8 (context loss)**: SDK adapters can pass cleaned history on retry. ~4 failures reduced.

### 6.2 What this preserves

- **Coding-agent agnosticism** — orchestrator sees one interface, dispatches by config.
- **Drop-in extension** — `~/.chanakya/agents.d/*.json` still works; new entry chooses tier.
- **MCP host mode** — `chanakya serve` is unchanged. Host agents still call `spawn_agent`.

### 6.3 PR coupling — decouple it

Independent of tier. Make `publishMode='none'` the default. Add `'commit'` mode (commit locally, no push). PR mode opt-in. Aligns with Aider (auto-commit) and OpenCode (no git). Class 4 (6 failures) and most of class 5 destructive (4 failures) eliminated.

## 7. Trade-offs

**Cost of SDK adapters** — per-agent code paths grow. Currently chanakya has ~four `CodingAgent` implementations (gemini.ts, claude-code.ts, antigravity.ts, opencode.ts), each ~100–200 lines mostly bootstrap and CLI flag plumbing. SDK adapters would replace bootstrap + spawn + parse-stdout with SDK init + event stream consumer. Net: probably similar LOC, but each adapter is now coupled to the SDK API instead of the CLI flag surface. Breaking changes ride the SDK upgrade cycle.

**SDK stability** — Claude Agent SDK is recent (renamed from Claude Code SDK). Codex SDK is recent. Gemini CLI SDK is recent. All are likely to break. Today's CLI wrap insulates us from those breaks at the cost of opacity. Mitigation: pin SDK versions, treat each SDK adapter as a drop-in we can revert to CLI wrap if upstream breaks badly.

**Mixed observability across tiers** — operators see rich events for tier A/B, sparse events for tier C. Mitigation: keep the existing event schema (`agent_started`, `tool_call`, `tool_result`, `task_complete`); SDK adapters fan their richer streams into the same schema, CLI adapters keep current behavior. Post-hoc analysis (Phoenix tailer, analyzer) doesn't change.

**LLM-provider abstraction is now duplicated** — Claude SDK, Codex SDK, Gemini SDK each manage their own LLM call. We don't get a single "swap providers" knob like Aider's LiteLLM. But that's not what users want here — they want to pick the *coding agent*, not the underlying model. Different abstraction layer.

## 8. Decision criterion

Validate the hypothesis with a spike:

1. Implement `SdkAgentAdapter` for Claude Code only, using `@anthropic-ai/claude-agent-sdk`.
2. Run the same 5–10 dispatches through both adapters (current `claude-code.ts` CLI wrap and the new SDK adapter).
3. Measure: success rate, time-to-first-PR, observability (count of structured events emitted).
4. If SDK adapter has fewer failures, less time, more events for the same intent → roadmap pivot.
5. If not → keep CLI wrap, fix the seams in classes 3, 4, 9 directly.

The spike does not require commitment. We can produce both adapters in the codebase concurrently, gated behind a flag, and migrate per-agent as each SDK matures.

## 9. Open questions

1. **Claude Agent SDK sub-agent support** — does it expose Claude Code's `Agent` tool primitive directly, or only the top-level loop? If only top-level, sub-agent fan-out remains chanakya-side.
2. **Codex SDK feature parity** — does the SDK match the Codex CLI's tool surface, or is it a subset? (Same question for Gemini SDK.)
3. **OpenCode HTTP server stability** — is `opencode serve` production-ready or experimental? Auth model is `OPENCODE_SERVER_PASSWORD` — adequate for local dev, less so for shared infra.
4. **AG.app upgrade risk** — `@sanchaymittal/antigravity-cli` reverse-engineers the AG sidecar ConnectRPC protocol. AG.app upgrades may break the protocol. Mitigation: pin `@sanchaymittal/antigravity-cli` version in chanakya `package.json`; test against AG.app upgrades on a soak window before bumping.
5. **`runAgent` API surface** — does the exported `runAgent` accept the params chanakya needs (intent, model, sandbox, MCP url, tool whitelist)? Audit before P41 Phase 1 deliverable (3) lands. See `docs/p41-arch/02-differentiation-plan.md` Phase 1.

## 10. Quota and capability optimization

The user's primary goal is to spread workload across owned subscriptions so no single quota becomes the bottleneck. Today the scorer ensemble has `quota`, `availability`, `bench`, `effort`, `priority`, `cost`, `constraints`, but the data feeding them is thin:

- **`quota`** scorer reads `~/.chanakya/quota-cache.json` populated by best-effort probes (`gemini -p hi`, `ag --version`, etc.). The probe is brittle (memory: `feedback_gemini_probe_hang.md`, `feedback_quota_cache_pinned_agent.md`).
- **`bench`** uses ZeroEval scores per model, but the agent ↔ model mapping is hardcoded in the catalog. Sonnet/Haiku/Opus inside Claude all map to one `claude-code` agent entry.
- **`availability`** is binary; doesn't capture "agent works but with degraded model."

SDK tier turns these into structured signals:

| Scorer | Today (CLI-wrap) | Tomorrow (SDK adapter) |
|--------|-------------------|-------------------------|
| `quota` | best-effort CLI probe | API response headers (`x-ratelimit-remaining-requests`, `retry-after`); structured 429 errors; usage events |
| `bench` | per-model score, agent picks first viable model | per (agent, model) tuple; can pick Haiku in Claude when Opus is rate-limited |
| `availability` | binary | (agent OK, model OK) tuple |
| `cost` | static price table | live (input + output tokens reported per-event) |

The hybrid adapter design unlocks all four. CLI tier C keeps current behavior — adequate for Antigravity which has no quota concept anyway.

### 10.1 Quota-utilization routing

With per-(agent, model) quota state, the routing decision becomes:

```
score(agent, model | intent, effort) =
    bench(agent, model | intent)        # capability fit
  * quota_health(agent, model)          # remaining headroom (0..1)
  * priority_weight(intent.priority)
  / cost(agent, model | effort)         # tokens × price
```

The user's "use whatever quota I have" goal is the `quota_health` factor. The "best for the task" goal is the `bench(agent, model | intent)` factor. The two compose naturally; the existing `weighted ParamScorer ensemble` (memory: `project_chanakya_selection_state_2026_04_30`) supports this once the data feeding it is structured.

### 10.2 Capability-fit examples

| Intent class | Likely best (capability) | Likely best (cheap, when quota tight) |
|--------------|--------------------------|----------------------------------------|
| Long refactor | Claude Sonnet | Claude Haiku |
| Code review | Haiku / Gemini Flash | Gemini Lite |
| Architecture / planning | Claude Opus / GPT-5 | Sonnet |
| Browser-aware (DOM, web app debugging) | Antigravity | (no fallback, queue or fail) |
| Tight test fix | Codex GPT-5 / Sonnet | Haiku |

Today chanakya can pick the agent but not the model inside it (catalog hardcodes one model per agent). The hybrid adapter lifts that constraint for tier A and B.

## 11. Next steps

Detailed phased plan lives in **`docs/p41-arch/02-differentiation-plan.md`**. Summary:

1. **Phase 1 (foundation)** — `AgentAdapter` interface + Claude SDK adapter + AG in-process adapter, behind `--adapter-tier=sdk` flag. `publishMode='none'` default ships independently.
2. **Phase 2 (parity)** — per-(agent, model) scoring, tool whitelist enforcement, structured errors, retry-in-loop, cleaned-history transfer, reflection loop port.
3. **Phase 3 (differentiation)** — quota arbitrage routing, time-budget aware effort, sibling-aware DAG, cross-agent handoff polish, live ReAct streaming, MCP host mode polish.
4. **Phase 4 (ecosystem)** — Codex SDK adapter, Gemini SDK adapter, OpenCode HTTP adapter, ZeroEval bench refresh.

First commit: `feat/p41-r1-publish-mode-default-none` (independent, ships now). Then `feat/p41-r2-agent-adapter-interface` (design + types, no runtime change). Then SDK / module adapter spikes.

---

## Appendix A: Failure-class to fix-tier mapping

(Appendix uses original §10 numbering; section 10 was renamed §11 above.)



| Class | Count | Tier A (SDK) | Tier B (HTTP) | Tier C (CLI) |
|-------|-------|--------------|---------------|--------------|
| 1. CLI subprocess opacity | 8 | gone | gone | persists |
| 2. Quota silent failure | 10 | structured errors | structured errors | persists |
| 3. Brief fragility | 11 | tool whitelist | tool whitelist | partial (config-driven prompt) |
| 4. PR coupling | 6 | gone if `publishMode='none'` default | gone | gone |
| 5. Salvage destructive | 4 | obsolete | obsolete | persists |
| 6. State/race | 7 | mostly gone | mostly gone | persists |
| 7. Cascade tax | 3 | retry-in-loop replaces | retry-in-loop replaces | persists |
| 8. Context loss | 4 | shared cleaned history | shared cleaned history | persists |
| 9. Tracking gaps | 11 | gone | gone | persists |
| 10. Other (selection/cache) | 7 | unchanged | unchanged | unchanged |
| **Total** | **71** | **~50 fixed** | **~50 fixed** | **~10 fixed (PR + salvage)** |

For the dispatch mix where most runs go through Claude/Gemini (tier A), the expected failure-class reduction is on the order of two-thirds of documented failures.
