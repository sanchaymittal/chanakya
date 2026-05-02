# P41-r8 — CLI-tier sunset plan

Status: proposed (2026-05-02)

## Why

PR #324 validated all four SDK adapters end-to-end against real LLMs:

| Agent | runId | Outcome |
|---|---|---|
| Gemini | `ec585fdf-…` | task_complete, $0.0101, 4 tool calls |
| Codex | `9bcc4597-…` | state:completed via `gpt-5.4` (472k/6.7k tokens) |
| OpenCode | `b81579f0-…` | wiring confirmed (account billing block on LLM call, adapter correct) |
| Antigravity | (sub-agent) | task_complete, state:completed |

Maintaining two implementations per agent (`src/agents/{name}-agent.ts` CLI-tier
subprocess wrap PLUS `src/agents/adapters/{name}.ts` SDK-tier in-process
adapter) is roughly 2× the change cost per feature. The validation gate from
`feedback_validate_sdk_adapters_before_sunsetting_cli_tier.md` is satisfied for
three of the four — only Claude lacks an SDK adapter.

## Scope

CLI-tier files on disk:

- `src/agents/gemini-agent.ts` (105 LOC)
- `src/agents/opencode-agent.ts` (88 LOC)
- `src/agents/antigravity-cli-agent.ts` (112 LOC)
- `src/agents/claude-agent.ts` (91 LOC) — **NOT in sunset scope** (no SDK alternative)

Total deletable: 305 src LOC + ~700 test LOC across 4 unit test files.

## Phases

### Phase 1 — Build Claude SDK adapter (P41-r7)

Prerequisite for any CLI sunset because Claude has no SDK alternative today.
Adds `src/agents/adapters/claude.ts` driving `@anthropic-ai/sdk` (or the
Managed Agents Beta if it ships in time). Validation pattern matches Gemini /
Codex / OpenCode / AG: real-LLM dispatch via
`chanakya run --agent claude-code --adapter-tier=sdk --publish-mode none`,
must produce tool_calls + task_complete + non-zero token rollup.

Estimate: 1-2 weeks. Scope is a separate plan doc — not in this PR.

Until P41-r7 lands, Claude continues to use the CLI subprocess wrap and
nothing in this sunset plan touches `src/agents/claude-agent.ts`.

### Phase 2 — Per-agent default tier

Add `defaultTier?: 'cli' | 'sdk'` to `AgentEntry` in `src/agents/catalog.ts`.
Set:

| Agent | defaultTier |
|---|---|
| gemini | `sdk` |
| opencode | `sdk` |
| antigravity | `sdk` |
| claude-code | `cli` (unchanged) |

When `--adapter-tier` is unset on the CLI, resolve from the selected agent's
`defaultTier` (current behavior: hardcoded `'cli'` at `src/cli/index.ts:64`).
This makes `chanakya run --agent gemini "<intent>"` route through the SDK
adapter by default while preserving Claude behavior.

Reversibility: explicit `--adapter-tier=cli` still works for the three SDK
agents — operators can fall back during the soak.

Estimate: half a day. Single PR. No production breakage — flag-driven.

### Phase 3 — Delete CLI-tier files for SDK-default agents

After Phase 2 has soaked for one release cycle (or a fixed N-day window;
recommend 14 days based on prior cleanup-PR cadence), delete:

- `src/agents/gemini-agent.ts`
- `src/agents/opencode-agent.ts`
- `src/agents/antigravity-cli-agent.ts`
- `tests/unit/gemini-argv.test.ts` (37 LOC)
- `tests/unit/opencode-agent.test.ts` (229 LOC)
- `tests/unit/antigravity-cli-agent.test.ts` (226 LOC)

Update:

- `src/agents/catalog.ts` `_makeAgent()` switch — remove three cases,
  short-circuit unreachable for `defaultTier:'sdk'` agents.
- `src/agents/catalog.ts` `AGENT_CATALOG` — drop `cli` field (no longer
  meaningful) from those three entries OR add a discriminator. Recommend
  the latter: `kind: 'cli' | 'sdk-only'`.
- `src/runtime/subagent-mcp-stdio.ts` — drop CLI agent imports.
- `src/runtime/harness.ts` — keep the subprocess loop intact; Claude still
  needs it. Audit for dead branches once more agents move off CLI.
- `tests/unit/agent-model-interface.test.ts` (36 LOC) — refactor to test
  only ClaudeAgent (or remove if redundant with adapter contract tests).
- `tests/unit/harness-token-capture.test.ts` (126 LOC) — refactor or
  remove case-by-case; depends on whether the CLI-tier capture path
  still has Claude-specific tests.

Estimate: 1-2 days. Watch CI carefully — many transitive imports.

### Phase 4 — Full CLI sunset (after Claude SDK)

Once `src/agents/adapters/claude.ts` is validated end-to-end:

- Set `defaultTier: 'sdk'` for `claude-code`.
- Delete `src/agents/claude-agent.ts` + `tests/unit/claude-agent.test.ts`
  (189 LOC).
- Audit and prune `src/runtime/harness.ts` subprocess loop.
- Remove `--adapter-tier=cli` flag entirely or lock to sdk-only.

## Open questions

1. **Drop-in JSONs.** Per `~/.chanakya/agents.d/` discoverability spec, users
   can register custom agents without source changes. Sunset must not break
   third-party CLI agents registered via drop-in. Need a check: do any
   drop-ins exist that still rely on `_makeAgent(...)` returning a
   subprocess `CodingAgent`? If yes, drop-ins need migration guidance.
2. **`subagent-mcp-stdio.ts`.** This file imports `ClaudeAgent` for the
   stdio MCP server path. Phase 3 should NOT touch it; Phase 4 cleans up
   when Claude is migrated.
3. **Decision-cache invalidation.** `src/agents/decision-cache.ts` uses a
   24h TTL. If a previously-cached decision was for the CLI tier, the
   cache key needs to invalidate when `defaultTier` flips. Cheap fix:
   bump the cache schema version in Phase 2.

## Risks

- **Token-usage rollup parity.** SDK adapters write `source = "sdk:<agent>"`
  to SQLite (PR #324 fix); CLI tier writes `source = "<agent>"`. The
  `chanakya usage` reader handles both via `agent_started` event anchoring
  (PR #324 also). Verify reader covers both formats before Phase 3 deletion.
- **Cost-attribution gap during soak.** If Phase 2 ships with no integration
  test exercising `defaultTier:'sdk'` end-to-end, regressions land
  unnoticed. Add a non-skipped integration test that exercises the
  resolved default for at least one agent.
- **Antigravity SDK package version drift.** AG adapter relies on
  `@sanchaymittal/antigravity-cli@0.1.1` `discoverSidecar(ctx)` shape.
  Bumping that package may regress without notice. Lock the version in
  package.json and add a regression test that exercises the expected
  ctx-arg signature.

## References

- PR #319 (`feat(p41-r2)`): Gemini Track 2 SDK adapter merged 2026-05-02.
- PR #320 (`chore`): live-smoke removal merged 2026-05-02.
- PR #324 (`fix(p41-r2)`): wired `--adapter-tier`, fixed 6 Gemini bugs +
  Codex + OpenCode + AG, added `agent_error` event surfacing, vitest
  fallback path. Merged 2026-05-02.
- `feedback_validate_sdk_adapters_before_sunsetting_cli_tier.md`
- `project_chanakya_sdk_adapter_validation_state_2026_05_02.md`
- `feedback_ts_compiles_dynamic_import_to_require_under_cjs.md`
