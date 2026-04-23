# Chanakya Production-Ready: Adapter Integration Audit & Hardening Plan

**Date:** 2026-04-23
**Status:** Spec — pending implementation plan
**Scope:** Sub-agent adapter reliability + observability parity (Phase 1). Orchestrator-as-agent (Phase 2) is explicitly deferred to a separate spec cycle.

## Problem statement

Chanakya's base proposition is "any coding agent as harness, others as sub-agents." A 5-way parallel audit of the adapter surface (antigravity, gemini, claude, opencode, and the cross-cutting harness/selection layer) shows that **sub-agent reliability is uneven** and the **harness role is hard-coded to Chanakya's own Node.js process** rather than being a pluggable agent role. This spec defines the work required to get sub-agent integrations production-ready (Phase 1) and frames the separate design cycle needed for the base proposition (Phase 2).

## Audit summary — current state of each integration

### antigravity-cli (`src/agents/antigravity-cli-agent.ts`, 98 LOC)
- PR #114 (empty-stdout → failure) and PR #115 (eager stderr, timeout-with-no-tool-activity → failure) are merged and working.
- **Ship-blocker on active branch `fix/adapter-ag-run-not-chat` (PR #116):** `tests/unit/antigravity-cli-agent.test.ts` lines 28, 87–102 still assert `ag chat` arguments while the implementation now spawns `ag run`. Tests will fail on spawn-arg assertions and on the missing `-s <session-id>` flag.
- Tokens are hardcoded to zero (`harness.ts` lines 91–92) — `ag` does not expose token metadata.
- Stderr is persisted to `.chanakya/runs/<runId>/stderr.log` eagerly.
- `isOneShot() = true`. Harness classifies one-shot success as exit=0 AND (non-empty stdout OR tool_call events).

### gemini (`src/agents/gemini-agent.ts`, 84 LOC)
- Spawn: `gemini -m <model> -p <prompt> --yolo`.
- **Silent quota exhaustion is indistinguishable from real completion** — both manifest as process exit with empty stdout; both are mapped to failure but without a distinct `quota_exhausted` status.
- Exit code is discarded (`harness.ts` line 203 — `proc.on('exit')` fires but exit code is not recorded to events or surfaced to caller).
- Tokens always zero. Gemini CLI MCP agent mode does not emit token stats; the documented workaround (read `~/.gemini/tmp/<runId>/chats/*.json`) is not implemented.
- 3.x preview tier has no `run_shell_command` tool — the adapter performs no runtime detection and tasks that need git/gh fail at runtime with no graceful message.
- Hard-depends on mempalace MCP (`gemini-agent.ts` lines 34–36) — throws opaquely if `~/.gemini/settings.json` lacks the mempalace entry.

### claude-agent (`src/agents/claude-agent.ts`, 66 LOC)
- `available()` hardcoded to `false`; CLI guard in `src/cli/index.ts` exits with an explanatory error on `--agent claude-code`.
- Root cause is upstream and unfixable: Claude CLI 2.1.x silently marks chanakya's `StreamableHTTPServerTransport` MCP server as `status:"failed"`. No JSON-RPC requests are issued, no stderr is emitted. Reproduced with `mcp-remote`, native HTTP config, and `--strict-mcp-config`.
- Production Claude integration is the in-session Agent tool (Agent SDK), not this adapter. That path is out of scope for adapter-level hardening.
- Two stale task briefs (`docs/tasks/fix-claude-code-subagent.md`, `docs/tasks/fix-claude-code-deep.md`) should be archived.

### opencode (`src/agents/opencode-agent.ts`, 87 LOC, added PR #110)
- Spawn: `opencode run --model <model> --format json --dangerously-skip-permissions <prompt>`.
- Inherits harness-level guards from PR #114/#115 (empty-stdout → failure, timeout-with-no-tool-activity → failure).
- **No integration test verifies that opencode actually invokes the remote MCP config** the adapter writes to `opencode.json`. Only spawn-arg unit tests exist.
- Token extraction falls through to `parseClaudeTokens(stdout)` — untested against opencode's JSON output schema; likely returns zero silently.
- Stderr file is created lazily on first `data` chunk; if opencode crashes synchronously before its first stderr write, the file is never created and stderr is lost.

### harness + selection (cross-cutting)
- `CodingAgent` interface is role-agnostic (no metadata to declare "orchestrator-capable" vs "sub-agent-only").
- `AGENT_BOOTSTRAP_RULES` (`src/agents/bootstrap-content.ts`) injects `@./skills/spawn-agent.md` into **every** spawned agent, including workers. Documented as a known bug in `docs/tasks/fix-worker-bootstrap-leak.md` (unfixed): workers can recursively dispatch via `chanakya run`, which contradicts worker-role semantics.
- `src/cli/commands/serve.ts` runs stdio-only. There is no HTTP-MCP mode that an arbitrary spawned agent could connect to while acting as orchestrator.
- Expert router (`router-expert.ts`) subprocess-invokes `chanakya run` with `CHANAKYA_EXPERT_ROUTER=1` to prevent recursion — this works but means "expert" is always another chanakya process, not a pluggable agent.
- Verdict: the orchestrator role is the Chanakya Node.js process, not any spawned agent. "Any coding agent as harness" is aspirational, not shipped.

### Untracked session-threads files
`src/cli/commands/run-stream.ts` and `src/cli/commands/run-threads.ts` are Phase 23 follow-ups (event-timeline viewer and thread-status dashboard) — observability tools for session threading, not abandoned WIP. They should be included in the P1 milestone where events/observability work is consolidated.

## Out of scope

- **Claude CLI adapter repair.** Upstream-unfixable. Adapter remains gated at `available()=false`; stale fix-tasks archive in P4.
- **Orchestrator-as-agent implementation.** The base-proposition gap is significant enough (role metadata + MCP client mode + new orchestrator shell) that it belongs in its own spec + plan cycle. Phase 2 is scoped in §P3 below but not implemented here.

## Approach

Severity-sequenced, one PR per P-level to contain conflict risk across shared files (`harness.ts`, `token-parser.ts`, `session.ts`).

### P0 — Ship-blocker (fix *before* merging any other work)

**PR #116 stale test fix.** Update `tests/unit/antigravity-cli-agent.test.ts` lines 28, 87–102 to match the `ag run` spawn contract. Specifically:
- Replace `chat` subcommand assertions with `run`.
- Remove `-s <session-id>` flag assertion (the new contract folds session ID into the intent string).
- Add assertion that `.ag/mcp.json` is written to the workdir with HTTP transport config.
- Keep existing oneShot classification tests intact — those are not affected.

This is the first milestone of the implementation plan, not buried in a "cleanup" section.

### P1 — Correctness (silent-failure hardening)

Three independent issues, one PR each to bound reviewer scope:

1. **Bootstrap leak fix** (`docs/tasks/fix-worker-bootstrap-leak.md`). Remove orchestrator-only skill references from sub-agent bootstrap. Mechanism: role-aware `AGENT_BOOTSTRAP_RULES` — default to sub-agent bootstrap; orchestrator bootstrap is opt-in for Phase 2.
2. **Gemini quota-vs-failure disambiguation.** Adapter-level probe on exit-with-empty-stdout: run `gemini -p "hi"` quota check, map to new `quota_exhausted` status distinct from `failure`. Surface in events.jsonl and in run summary. (Exit-code recording is covered uniformly in P2.3 — not repeated here.)
3. **Opencode MCP integration test.** Live smoke test that verifies opencode actually invokes a chanakya-registered MCP tool when the remote config is written. Unit tests alone are insufficient; use a stub HTTP MCP server and assert tool call.

### P2 — Observability parity

Make cross-adapter behavior uniform:

1. **Token extraction parity.**
   - Gemini: implement the `~/.gemini/tmp/<runId>/chats/*.json` reader referenced in `feedback_gemini_token_limitation.md`.
   - Opencode: validate opencode's `--format json` schema; if it exposes token counts, wire them into `parseOpencodeTokens`; if not, document the gap explicitly and stop silently returning zero via `parseClaudeTokens`.
   - Antigravity: no action — ag does not expose token metadata. Document as a known gap.
2. **Stderr eager creation.** Apply PR #115's pre-create pattern uniformly so opencode (and any future adapter) cannot lose synchronous-crash stderr.
3. **Exit code in events.** Add `exit_code` field to `run_complete` events for all one-shot adapters.

### P3 — Base-proposition (design spec only, no implementation in this phase)

Write a follow-up spec (separate file, separate brainstorm cycle) covering:
- `CodingAgent.role?: 'orchestrator' | 'subagent'` interface extension.
- HTTP-MCP mode for `chanakya serve` so a spawned agent can act as orchestrator.
- An "orchestrator shell" primitive: a thin adapter that wraps any agent capable of MCP-client calls into the orchestrator role.
- Validation: prove the base proposition by running `antigravity` as orchestrator dispatching to `gemini` sub-agent (or reverse).

This spec may be written in parallel with P0–P2 implementation, but it does not block Phase 1 shipping.

### P4 — Cleanup

- Archive `docs/tasks/fix-claude-code-subagent.md` and `docs/tasks/fix-claude-code-deep.md` with a closing note: "wontfix, upstream dependency, see 2026-04-23 production-ready spec."
- Remove or update `feedback_chanakya_claude_agent_broken.md` to point at the formal decision.

## Rollout

- **One PR per P-level.** Rationale: P1 and P2 both touch `harness.ts`, `token-parser.ts`, and `session.ts`. Batching would create large merge conflicts and obscure review.
- P0 ships on current branch `fix/adapter-ag-run-not-chat` (PR #116) as a test fix commit. Do not retitle the PR.
- P1 ships as 3 separate PRs (bootstrap leak / gemini quota / opencode integration test) that can go in any order after P0.
- P2 ships after P1 (touches overlapping files).
- P3 spec lands on main as documentation; implementation plan is a separate cycle.
- P4 ships last (pure cleanup).

## Success criteria

Phase 1 is done when:
- PR #116 tests pass against the `ag run` contract.
- A worker spawned by `chanakya run` cannot accidentally invoke `chanakya run` recursively (bootstrap leak closed).
- Gemini quota exhaustion surfaces as a distinct status in events.jsonl and run summary, not as generic failure.
- All 3 working adapters (antigravity, gemini, opencode) emit exit codes and stderr artifacts consistently.
- Token extraction is correct-or-explicitly-documented-as-gap for each adapter.
- Opencode has an integration test proving MCP tools are actually invoked.
- Phase 2 spec exists as a follow-up document.

## References

- Audit findings synthesized from 5 parallel Explore agents, 2026-04-23.
- Memory: `project_chanakya_ag_fix_pr114.md`, `project_chanakya_ag_observability_pr115.md`, `feedback_agent_adapter_observability_gaps.md`, `feedback_chanakya_claude_agent_broken.md`, `feedback_gemini_quota.md`, `feedback_gemini_token_limitation.md`, `feedback_gemini_3x_no_shell.md`, `feedback_chanakya_recursive_dispatch.md`.
- Related specs: `docs/superpowers/specs/2026-04-15-agent-registry-design.md`, `docs/superpowers/plans/2026-04-20-model-decision-tree.md`.
- Unfixed upstream: `docs/tasks/fix-worker-bootstrap-leak.md`.
