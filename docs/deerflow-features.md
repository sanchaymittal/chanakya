# DeerFlow Features — Chanakya Adoption Candidates

Extracted from DeerFlow harness core (592 files, graph analysis 2026-04-15).
Status: POSSIBLE / ON TABLE — not committed to roadmap.

---

## Tier 1 — High value, aligned with vision

### Docker Sandbox (Phase 25)
**DeerFlow:** `LocalSandbox` / `AioSandbox` / K8s provisioner. Isolated filesystem per thread.
**Chanakya:** Git worktrees today. Docker sandbox = multi-tenant safety, Clickclaw bundling.
**Effort:** Medium. DeerFlow's sandbox tools.py is 1300+ lines — don't copy, learn the patterns.
**Key patterns:**
- Virtual paths: agent sees `/mnt/workspace`, host sees real path
- Path traversal guard: reject `..` segments
- Sandbox audit middleware: log all file/shell ops

### Guardrails / Allowlist (future)
**DeerFlow:** `AllowlistProvider` + `GuardrailMiddleware` — blocks tool calls by name/pattern.
**Chanakya:** No guardrails today. Relevant for Clickclaw multi-tenant.
**Effort:** Low. Middleware pattern straightforward.
**Key patterns:** `evaluate(tool_call) → allow/deny/redact`

### Tool Search / Deferred Loading (future)
**DeerFlow:** `DeferredToolRegistry` — tools loaded on demand, not all upfront.
**Chanakya:** All 13 MCP tools always loaded. Deferred loading = faster startup for large toolsets.
**Effort:** Low-medium.

---

## Tier 2 — Interesting, lower priority

### Long-Term Memory
**DeerFlow:** `clear_memory()` / `export_memory()` / `import_memory()` — cross-session fact storage.
**Chanakya:** Ephemeral per run. MemPalace handles Claude Code's memory separately.
**Chanakya relevance:** Agent memory (Gemini remembers past runs) vs harness memory (different).
**Effort:** High. Needs embedding/retrieval stack.

### LLM Retry & Circuit Breaker
**DeerFlow:** `CircuitBreakerConfig`, retry with exponential backoff, error classification.
**Chanakya:** No retry today. Gemini quota exhaustion = silent failure.
**Effort:** Low. Wrap Gemini CLI spawn with retry logic.
**Quick win:** `chanakya run` retries on quota error with `--model gemini-2.5-pro` fallback.

### Subagent Limit Middleware
**DeerFlow:** Truncates excess `task` tool calls from a single model response (prevents runaway delegation).
**Chanakya:** No limit today. Harness could spawn unlimited parallel agents.
**Effort:** Very low. Add `max_parallel_agents` config.

### Token Usage Tracking (Middleware)
**DeerFlow:** `TokenUsageMiddleware` — logs input/output/total per model call.
**Chanakya:** Already has token tracking (Phase 10, PR #41). Different approach but same goal.
**Gap:** DeerFlow tracks per middleware call; Chanakya tracks per agent run.

### Summarization Middleware
**DeerFlow:** Auto-summarizes long conversation history to keep context small.
**Chanakya:** Session compaction handled by Claude Code natively. Gemini CLI handles its own.
**Relevance:** Low. Agents manage their own context.

---

## Tier 3 — DeerFlow-specific, not aligned

### ACP Agent Protocol
**DeerFlow:** HTTP protocol for invoking external agents (Claude Code, Codex via ACP adapters).
**Chanakya:** Already does this natively for CLI agents — no protocol layer needed.
**Skip:** Chanakya's direct CLI spawn is simpler and works today without adapters.

### LangGraph State Persistence (checkpointer/store)
**DeerFlow:** LangGraph checkpointer for resuming graph execution mid-step.
**Chanakya:** SQLite events + session recovery (Phase 24) is simpler and sufficient.
**Skip:** Don't add LangGraph dependency.

### IM Integrations (Telegram/Slack/Feishu)
**DeerFlow:** Bot receivers for messaging apps.
**Chanakya:** CLI-first. Out of scope unless specifically requested.

### Frontend / UI
**DeerFlow:** Full React chat interface.
**Chanakya:** CLI only. Clickclaw provides UI if needed.

---

## Sandbox for Clickclaw — specific notes

Clickclaw could bundle Chanakya with:
1. **Pre-configured environments** (`node-sandbox`, `python-sandbox`, `go-sandbox`)
2. **Per-user isolation** — each Clickclaw user gets their own container, isolated filesystem
3. **Resource limits** — CPU/RAM/disk caps per run (Docker `--cpus`, `--memory`)
4. **Network policy** — `none` by default, `bridge` for agents that need web access
5. **Audit log** — all file/shell ops logged per run (DeerFlow's `SandboxAuditMiddleware` pattern)

DeerFlow's virtual path pattern is worth adopting:
- Agent always writes to `/mnt/workspace` (stable, predictable)
- Host maps this to per-run container path (isolated)
- Clickclaw sees clean outputs in `/mnt/outputs`
