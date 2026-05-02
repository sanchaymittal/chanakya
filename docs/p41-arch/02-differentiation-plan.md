# Phase 41 — Differentiation Plan: Beat Claude Code Subagent Flow

**Status:** Plan, pre-approval.
**Scope:** How chanakya competes with — and exceeds — Claude Code's `Agent` tool, Codex SDK runs, Gemini CLI SDK sessions, OpenCode HTTP sessions, and direct AG sidecar usage. Aider is **out of scope** for P41 (user direction 2026-05-01).
**Owner:** sanchaymittal
**Date:** 2026-05-01
**Companion:** `docs/p41-cli-wrap-analysis.md` (problem framing).

## 0. Goal

Not just match Claude Code subagent UX. **Beat it** by leaning into chanakya's structural advantages (multi-provider quota arbitrage + DAG + extensible scorers + MCP host mode) while closing the in-process-loop gap that CLI-wrap created.

A user who has Claude Pro + ChatGPT Pro + Gemini Pro + Antigravity should reach for chanakya, not Claude Code's `Agent` tool, because chanakya routes the dispatch to whichever paid quota currently has headroom and is the best fit for the intent — without losing the live observation, structured events, or scoped tool surface that Claude Code's subagent provides.

## 1. Capability matrix — chanakya vs alternatives

| Capability | Claude Code `Agent` tool | Codex SDK | Gemini CLI SDK | OpenCode HTTP | AG sidecar (via your fork) | **chanakya (today)** | **chanakya (P41 target)** |
|------------|--------------------------|-----------|----------------|---------------|----------------------------|----------------------|----------------------------|
| Multi-provider routing | no (Anthropic only) | no (OpenAI) | no (Google) | per-call provider arg | multi-model via 1 quota | **yes (5 agents × 6+ models)** | yes + per-(agent, model) scoring |
| Quota observability | API headers, single-provider | API headers | API headers | provider-dependent | `snapshotUsage`/`diffUsage` | best-effort CLI probe | **structured per-(agent, model)** |
| In-process ReAct stream | yes (subagent owns own loop) | yes (streamed events) | yes (`AgentProtocol.subscribe`) | yes (event bus) | yes (Cascade RPC) | no (stdio scrape + JSONL polling) | **yes (Tier A/B adapters)** |
| Tool whitelist per dispatch | yes (`subagents.json`) | yes (per call) | yes (tool config) | yes (per-agent perms) | yes (filterable) | partial (per-CLI flags only) | **yes (interface-level)** |
| DAG / dependent tasks | no (flat: parent → children) | no | no | child sessions, no DAG | no | **yes (`TaskGraph` + `register_task`)** | yes + sibling-visible |
| Sibling task communication | no | no | no | parent only | no | **yes (`get_task_result`, `session_read`, `claim_task`)** | yes, polished |
| Live observation (external) | `/agent status` polling | none | none | server endpoint | none | **`ObserverServer` SSE per run** | yes, with structured event types |
| Headless MCP host mode | no | no | no | n/a (server itself) | no | **yes (`spawn_agent` MCP tool)** | yes, polished UX |
| Cross-provider fallback w/ history transfer | no | no | no | no | no | partial (cascade re-prompts from scratch) | **yes (cleaned-history transfer)** |
| Persistent SQLite state | no | no | no | yes (Drizzle) | session files | **yes (`runs`/`tasks`/`events`/`token_usage`)** | yes |
| OTel / Phoenix tracing | no | no | no | no | no | **yes (Phoenix tailer)** | yes |
| Drop-in agent registry | no | no | no | plugin SDK | no | **yes (`~/.chanakya/agents.d/*.json`)** | yes, with adapter tier hint |

Eight capabilities exist in chanakya today that no single comparator has. The P41 target adds three more.

## 2. Where chanakya is currently weaker than Claude Code subagent

| Gap | Today | Closure path |
|-----|-------|--------------|
| In-process ReAct stream | CLI subprocess opacity → stdio scrape | Tier A/B adapters (Claude SDK, AG via your fork, Codex/Gemini SDKs, OpenCode HTTP) |
| Tool whitelist enforcement | per-CLI flag plumbing, brittle | `AgentAdapter.start({ tools })` — interface concern, enforced before agent sees tools |
| Per-dispatch model selection | hardcoded one-model-per-agent in catalog | `AgentAdapter.supportedModels()` + scorer scores `(agent, model)` tuples |
| Structured error reporting | empty `task_complete("")` mistaken for success | SDK adapters surface structured errors (rate limit, content filter, context overflow) before reaching salvage |
| Retry-in-loop | full subprocess re-spawn between attempts | reuse same SDK session with exponential backoff; transfer history on hard pivot |
| Sub-agent rule enforcement | brief prose unenforceable | tool whitelist + `system_prompt` per adapter; brief becomes dispatch metadata, not the only knob |

Each closure is in the plan below. Closing all six puts chanakya at parity with Claude Code on those axes; the eight existing differentiators put us ahead.

## 3. Phased plan

### Phase 1 — Foundation (~3 weeks)

**Goal:** `AgentAdapter` interface + first two adapters land. Decouple PR. Ship as opt-in flag.

**Deliverables:**
1. `src/agents/adapter.ts` — `AgentAdapter` interface + `AgentEvent` schema + `QuotaState` + `ModelId`. Spec doc at `docs/p41-arch/01-agent-adapter-interface.md` (forthcoming).
2. `src/agents/adapters/claude-sdk.ts` — implements `AgentAdapter` via `@anthropic-ai/claude-agent-sdk`. Drop-in for current `claude-code.ts` CLI wrap, behind `--adapter-tier=sdk` flag.
3. `src/agents/adapters/index.ts` — registry for `AgentAdapter` implementations.
4. `src/core/dispatch-one-task.ts` — branch on adapter tier; SDK tier path skips sandbox-snapshot-replay, uses adapter's native tool surface.
5. `publishMode='none'` becomes default. PR opt-in via `--publish=pr` or `--mode=pr`. Branch: `feat/p41-r2-publish-mode-default-none`. Ships independently of (1)-(4).
6. `src/agents/adapters/antigravity.ts` — Tier B-minus adapter via `@sanchaymittal/antigravity-cli` for the user's existing AG quota. Multi-model gateway (gemini-3-flash, gemini-3.1-pro-high/low, claude-sonnet-4-6, claude-opus-4-6-thinking, gpt-oss-120b — 1 quota / 6 models). Phase 4 candidate: vendored ConnectRPC client for true streaming.

**Validation gate:** spike measures success rate, time-to-first-PR, structured event count for the same 10 dispatches under both old (CLI wrap) and new (SDK adapter) paths. Decision to roll out tier A as default is gated on the spike.

**Exit:** Claude SDK adapter + AG module adapter ship behind flag; PR coupling decoupled; 50%+ of documented opacity-class failures (classes 1, 9 in P41 analysis) measurably reduced for tier-B agents.

### Phase 2 — Parity activation (~3 weeks)

**Goal:** Close the six gaps from §2. Match Claude Code subagent UX while keeping chanakya advantages.

**Deliverables:**
1. **Per-(agent, model) tuple scoring** — extend `src/agents/scorers/registry.ts` to score the cross product. Bench scorer: `(agent, model | intent)`. Quota scorer: `(agent, model)` with live data from SDK adapter. Cost scorer: live token-cost data from `AgentEvent.usage`.
2. **Tool whitelist enforcement** — `AgentAdapter.start({ tools })` accepts whitelist. Claude SDK passes through; AG adapter filters via raw-inference path; CLI tier (only AG without your fork, OpenCode without HTTP, Codex/Gemini before SDK adoption) accepts but cannot enforce — emit warning event.
3. **Structured error reporting** — `AgentEvent.error` carries `{ kind: 'rate_limit' | 'context_overflow' | 'content_filter' | 'auth' | 'transient' | 'unknown', retryable: boolean, retryAfterMs?: number }`. Replaces today's empty-summary heuristic.
4. **Retry-in-loop** — `AgentAdapter.resume(history, message)` for SDK tier. On `rate_limit` with `retryAfterMs`, reuse same session after backoff. On hard fail, signal to dispatcher.
5. **Cleaned-history transfer on cascade** — when fallback fires (e.g. Claude rate-limited → AG), transfer cleaned conversation history (assistant turns filtered) to next adapter. Same conversation continuity as Aider's `Coder.create` swap, but for the cross-agent case.
6. **Reflection loop port** — when test/lint fails inside adapter run, emit it as next user message in same conversation, capped by `max_reflections`. Eliminates fresh-sandbox cascade tax for SDK tier.

**Exit:** chanakya feature parity with Claude Code subagent, plus quota-aware multi-provider + history-preserving fallback.

### Phase 3 — Differentiation (~4 weeks)

**Goal:** Capabilities Claude Code subagent cannot match.

**Deliverables:**
1. **Quota arbitrage routing** — `selectAgent` picks `(agent, model)` based on `bench × quota_health × priority / cost`. Live quota state from SDK adapters. Documented user-facing CLI: `chanakya run --intent "..." --priority high` routes to highest-quality available; `--priority cheap` routes to cheapest available. Default: balanced.
2. **Time-budget aware effort tier** — `--time-budget 30s` adds wall-clock weight to scorer ensemble. Prefer Haiku / Gemini Flash when time tight. Currently `effort` tier is token-budget only.
3. **DAG with sibling-aware sub-agents** — `register_task` already supports it. Polish: sibling visibility via `get_run_graph` is read-only today; add structured query (`get_sibling_status`, `await_sibling`). Document.
4. **Cross-agent handoff polish** — Phase 2 ships the mechanism; this surfaces it. CLI flag `--allow-handoff` enables; events show `agent_handoff` with reason. Replaces today's silent cascade.
5. **Live ReAct streaming via `ObserverServer`** — already present; fed by SDK adapter events instead of stdio scrape. Each `AgentEvent` becomes an SSE message. Run dashboard at `http://127.0.0.1:<port>` shows tool calls, thoughts, model decisions in near-real-time.
6. **Headless MCP host mode polish** — `chanakya serve` exposes `start_run` / `spawn_agent` / `spawn_agents_parallel`. Document. Provide `.claude-plugin/INSTALL.md`, `.codex/INSTALL.md`, `.opencode/INSTALL.md`, `.ag/INSTALL.md`. So any coding agent can drive chanakya. **This is what makes chanakya the meta-orchestrator — your preferred coding agent is the harness, chanakya is the dispatcher under it.**

**Exit:** chanakya is materially better than Claude Code subagent for users with multiple paid subscriptions and multi-step intents.

### Phase 4 — Ecosystem (~ongoing)

**Goal:** Cover the remaining target agents with SDK / HTTP adapters.

**Deliverables:**
1. `src/agents/adapters/codex-sdk.ts` — `@openai/codex-sdk` integration.
2. `src/agents/adapters/gemini-sdk.ts` — `@google/gemini-cli-sdk` + `@google/gemini-cli-core` integration. AgentProtocol.subscribe()-driven.
3. `src/agents/adapters/opencode-http.ts` — `opencode serve` HTTP client; auth via `OPENCODE_SERVER_PASSWORD` env.
4. ZeroEval bench refresh — actually populate the `bench` scorer for (agent, model) tuples; today the table is mostly empty (memory: `feedback_navigation_params.md`).
5. Drop-in tool registry — extend `~/.chanakya/agents.d/` to register custom MCP tools per agent (today's drop-ins are agents only).

**Exit:** All five target agents (Claude / Codex / Gemini / OpenCode / AG) on adapter tier; CLI wrap removed for all.

## 4. Validation strategy

For each phase, a measurable bar:

| Phase | Metric | Target |
|-------|--------|--------|
| 1 | Class 1 + 9 failures (opacity, tracking) for tier-A dispatches | ≥50% reduction vs CLI wrap baseline (10-dispatch spike) |
| 2 | Cascade tax (median time-to-first-PR when first agent fails) | ≥40% reduction vs current cross-CLI cascade |
| 3 | User dispatches that cross provider boundaries (quota arbitrage in action) | ≥1 measurable cross-provider continuation per 20 runs |
| 4 | Coverage | All 5 agents on adapter tier; CLI wrap deleted from `src/agents/` |

Measurement: each dispatch emits `AgentEvent` stream → SQLite `events` + JSONL → existing `chanakya analysis` produces metrics. Today's analysis is broken (memory: `project_chanakya_usage_observability_broken_2026_05_01`); fixing it is part of Phase 1 deliverable (4) since adapter tier emits events that analysis can sum directly.

## 5. Non-goals

- **Aider integration** — out of scope per user direction. Aider's mechanics (reflection loop, ChatSummary, cleaned-history transfer) are architectural inspirations applied across our adapters, not an Aider integration.
- **Replace LLM-provider abstraction with LiteLLM/Vercel SDK** — wrong layer. We abstract coding agents (each of which abstracts its own LLM). Adding LiteLLM under our agents would duplicate what they already do.
- **Public hosted version** — chanakya remains the user's local dispatcher. Hosting is a separate product question.
- **Replace Claude Code as a UI** — chanakya is a dispatcher, not a UI. Users keep their preferred coding agent as the harness; chanakya is invoked as MCP from inside it.

## 6. Risks

| Risk | Mitigation |
|------|------------|
| SDK breakages in Claude / Codex / Gemini upgrade cycles | Pin SDK versions, treat each adapter as drop-in revertable to CLI wrap; integration tests gate adapter changes. |
| `@sanchaymittal/antigravity-cli` API changes (your own fork) | You control it. Bump cautiously; chanakya `package.json` pins exact version. |
| AG sidecar protocol changes when AG.app updates | Handled today's via brittle CLI wrap; SDK path inherits same risk but at least surfaces structured errors. AG is owned by Google; expect breakage at AG.app upgrade boundaries. |
| Per-(agent, model) scoring complexity explodes | Bench data sparse. Mitigate by defaulting to per-agent score when per-model is missing. Iteratively populate. |
| Cross-agent handoff produces format-drift bugs | Aider's `Coder.create` filters assistant turns; we replicate that filter per-pair. Tests exercise each pair. |
| MCP host mode UX leakage (skill auto-loads) | Documented memory: `feedback_chanakya_recursive_dispatch.md`. Mitigate via per-host install instructions that explicitly disable nested chanakya skill. |

## 7. Success criteria — "better than Claude Code subagent"

A user picks chanakya over Claude Code's `Agent` tool when ANY of these apply:
1. They have **multiple paid subscriptions** and want to use whichever has quota.
2. They want a task **routed by capability**, not by which agent they happened to invoke.
3. They want **DAG / multi-step / dependent tasks** with sibling visibility.
4. They want **live external observation** of the agent's ReAct (e.g. on a dashboard).
5. They want their **preferred coding agent as the harness**, not the dispatcher (chanakya MCP host mode).
6. They want **graceful cross-provider continuation** when their first choice rate-limits.

For users in (1)-(6), chanakya is materially better. For users with one subscription and one-shot intents, Claude Code subagent is simpler and chanakya doesn't need to win — we just need to not be worse on the basic single-dispatch flow, which Phase 1+2 ensures.

## 8. Open questions

1. **Skill registry parity.** Claude Code subagents auto-load skills from `.claude/skills/`. Chanakya has skills in `skills/` (loaded via `GEMINI.md` `@./skills/` syntax for Gemini, varies per agent). Should chanakya have a unified per-adapter skill loading convention? Out of P41 scope but worth noting.
2. **CLI surface for DAG dispatch.** Today CLI registers a single root task; multi-task DAG is only available via MCP `spawn_agents_parallel` or in-agent `register_task`. Should `chanakya run` accept multi-intent DAG specs (YAML / JSON)? Phase 3 candidate.
3. **What does "best for task" mean operationally?** Bench scores are sparse and noisy. Phase 3 quota arbitrage routing depends on this. Consider: explicit user-facing intent classes (`refactor`, `review`, `debug`, `explain`, `test`, `arch`) each with a manual bench mapping until ZeroEval data improves.
4. **AG.app teardown risk.** AG is a young product owned by Google. If AG.app is sunsetted, the AG adapter dies. Acceptable risk — chanakya gracefully degrades to other adapters via scorer's `availability` filter.
5. **`runAgent` API surface** — does the exported `runAgent` accept the params chanakya needs (intent, model, sandbox, MCP url, tool whitelist)? Audit before P41 Phase 1 deliverable (3) lands. See `docs/p41-arch/02-differentiation-plan.md` Phase 1.

## 9. First commit boundary

Phase 1 deliverable (5) — `publishMode='none'` default — is independent and ships first.
- Branch: `feat/p41-r1-publish-mode-default-none`
- Touches: `src/types/task.ts`, `src/coordinator/run-coordinator.ts`, `src/cli/commands/run.ts`, tests
- Effect: removes 6 documented PR-coupling failures, preserves opt-in PR flow.

Phase 1 deliverable (1) — `AgentAdapter` interface — ships next as a design doc + types only.
- Branch: `feat/p41-r2-agent-adapter-interface`
- Touches: `src/agents/adapter.ts` (new), `docs/p41-arch/01-agent-adapter-interface.md` (new)
- No runtime change. Sets the contract.

Then Phase 1 deliverables (2)+(3) ship behind flag.
- Branch: `feat/p41-r3-claude-sdk-adapter`
- Branch: `feat/p41-r4-antigravity-module-adapter`
- Each is independent.

Phase 2-4 unfold per-deliverable as separate branches under the same `p41-` prefix.
