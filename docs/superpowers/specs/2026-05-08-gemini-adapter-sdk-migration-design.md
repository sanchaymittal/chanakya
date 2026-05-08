# cnk gemini adapter — SDK migration design

**Status:** draft, awaiting review
**Date:** 2026-05-08
**Owner:** sanchaymittal
**Supersedes:** subprocess-CLI gemini adapter at `cnk/src/adapters/gemini.ts`

## 1. Motivation

The current `cnk/src/adapters/gemini.ts` (600 LOC) wraps the `gemini` CLI binary via `spawn()` + `--output-format stream-json` NDJSON parsing. Its sibling `cnk/src/adapters/claude.ts` (382 LOC) runs the Anthropic SDK in-process and emits a richer `usage` event (model, sessionId, costUsd, durationMs, durationApiMs, numTurns, cacheCreationInputTokens, ephemeral5m/1hInputTokens, serviceTier, stopReason) plus a populated `done.summary` from the result message.

The notify-protocol smoke run on 2026-05-08 confirmed the gap empirically:

| field            | claude-code | gemini                       |
| ---------------- | ----------- | ---------------------------- |
| `data.summary`   | filled      | empty                        |
| `usage.costUsd`  | $0.04999    | absent                       |
| `usage.model`    | present     | absent                       |
| `usage.numTurns` | present     | absent                       |
| input tokens     | 3           | 20299 (sysprompt + autoload) |

Goal: bring gemini.ts to claude.ts parity (subagent-shape sysprompt, structured usage telemetry, populated summary, in-process SDK transport) while preserving the OAuth-from-cache free tier that anchors chanakya's agent-selection ladder.

## 2. Non-goals

- No new agent (`gemini-vertex`, `gemini-api-key`) variants — single OAuth-from-cache path for MVP.
- No MCP server discovery in cnk worker — defer until a concrete cnk use case appears.
- No IDE context, hooks, ChatRecording, or skills support inside the cnk gemini worker.
- No pricing-table / cost-compute logic — free tier is `costUsd: 0` until quota; paid-tier cost-compute is deferred to a future API-key adapter.
- No tier gate (`--adapter-tier=cli|sdk`) inside cnk. Direct in-place migration of `gemini.ts`, mirroring how `claude.ts` was done. The tier flag mentioned in `CLAUDE.md` belongs to `chanakya/`, not `cnk/`.

## 3. Decisions (locked)

| # | Decision                | Choice                                                                                                                                                                                                                                                                       |
| - | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Transport               | In-process SDK. Replace `spawn('gemini')` with imported `@google/gemini-cli-core`.                                                                                                                                                                                           |
| 2 | SDK choice              | `@google/gemini-cli-core` v0.41.2 (the engine behind `gemini` CLI; richer than `@google/genai`, includes agent loop + LoopDetectionService + AgentEvent protocol).                                                                                                           |
| 3 | Auth                    | `AuthType.LOGIN_WITH_GOOGLE` only. Reuses `~/.gemini/oauth_creds.json`. Free tier preserved. API-key fallback deferred.                                                                                                                                                      |
| 4 | Tools                   | Allowlist `[read_file, write_file, glob, grep_search, replace, run_shell_command]` via `coreTools` Config field. Names verified against `package/dist/src/tools/*.d.ts` static `Name` fields. Mirrors claude.ts `[Read, Glob, Grep, Edit, Write, Bash]` (gemini equivalents). No `save_memory`, no `activate_skill`, no MCP, no web fetch. |
| 5 | Cost telemetry          | `costUsd: 0` for OAuth-from-cache + `serviceTier: 'free-oauth'` marker on usage event. Quota exhaustion surfaces as `error.kind: 'rate_limit'` (existing classifier path).                                                                                                   |
| 6 | Thinking                | Disabled. Mirror claude.ts `thinking:disabled`. Set via `thinkingConfig: { thinkingBudget: 0 }` on Config or Turn (precise field resolved in implementation).                                                                                                                |
| 7 | LoopDetectionService    | ON. Catches infinite-loop runaway worker. cnk has no equivalent today.                                                                                                                                                                                                       |
| 8 | ChatCompressionService  | OFF. cnk runs are short-lived single-task; unlikely to hit context limit; extra summarization call wasted.                                                                                                                                                                   |
| 9 | IDE context / hooks / ChatRecording | OFF. cnk worker is headless, one-shot, no resume needed. Hooks add user-shell attack surface.                                                                                                                                                                    |
| 10 | Custom sysprompt        | Mirror `CNK_AGENT_PROMPT` from claude.ts. Replace gemini's default heavy sysprompt (file tree + tool docs + cwd autoload + GEMINI.md memory) with cnk-specific minimal prompt.                                                                                               |
| 11 | API surface             | `LegacyAgentSession.sendStream({message: {content: [{text: intent}]}})` returning `AsyncIterable<AgentEvent>`. Reason: validated end-to-end in spike (4.2s wall, 11 events, OAuth-cache reuse worked first try). Forward-compatible with future `AgentSession`-only release. |
| 12 | Version pinning         | Exact pin `"@google/gemini-cli-core": "0.41.2"`. Pre-1.0 + `"types":null` + `"exports":null` = float-pinning is false safety. Manual bump gated on regression tests.                                                                                                         |
| 13 | TypeScript surface      | Hand-authored typeshim at `cnk/src/adapters/types/gemini-cli-core.d.ts` declaring only the subset cnk uses (`Config`, `ConfigParameters` minimal subset, `LegacyAgentSession`, `AuthType`, `AgentEvent`, `AgentSend`). Avoids `// @ts-ignore` peppering.                     |
| 14 | Done.summary source     | Accumulate `message` events where `role:'agent' && content[].type==='text'`. The last `text` block emitted before `agent_end` becomes `done.summary`. Mirrors claude.ts `String(m.result ?? '')` pattern.                                                                    |
| 15 | Memory autoload         | Disabled. `~/.gemini/gemini.md` injection adds ~4-5K input tokens to every cnk worker (verified in spike). Set Config so MemoryDiscovery returns empty.                                                                                                                      |

## 4. Architecture

### 4.1 File layout

```
cnk/src/adapters/
├── gemini.ts                   # rewritten: ~250 LOC (down from 600)
├── types/
│   └── gemini-cli-core.d.ts    # NEW: hand-authored typeshim
└── _gemini-internal/           # NEW: split helpers for isolation + tests
    ├── build-config.ts         # buildCnkGeminiConfig(args): Config
    ├── translate-event.ts      # translateGeminiAgentEvent(evt): AgentEvent[]
    └── classify-error.ts       # classifyGeminiError(err): error AgentEvent
```

The `_gemini-internal/` underscore-prefix follows the existing convention for adapter-specific helpers (matches the claude.ts split pattern of exported `translateSDKMessage`, `classifyClaudeError`, `buildClaudeQueryOptions`).

### 4.2 Component contracts

**`buildCnkGeminiConfig({cwd, model, sessionId}): Config`**
- Pure function: input → `new Config({...})` instance pre-`initialize()`.
- Hardcodes: `coreTools` allowlist, `extensionsEnabled: false`, `mcpEnabled: false`, `enableAgents: false`, `skillsSupport: false`, `enableHooks: false`, `telemetrySettings.enabled: false`, `usageStatisticsEnabled: false`, `interactive: false`, `fullContext: false`.
- Sets thinking-disabled config, custom systemInstruction (CNK_AGENT_PROMPT), memory autoload off (precise field names resolved in impl spike).
- Caller invokes `await cfg.initialize()` then `await cfg.refreshAuth(AuthType.LOGIN_WITH_GOOGLE)`.

**`translateGeminiAgentEvent(evt: AgentEvent): cnkAgentEvent[]`**
- Pure function: one gemini-cli-core AgentEvent → zero or more cnk AgentEvent.
- Mapping table:
  | gemini-cli-core event | cnk event(s)                                                                                                       |
  | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
  | `agent_start`         | `agent_init_ok` (only first per session; subsequent suppressed)                                                    |
  | `session_update`      | dropped (model selection metadata, not user-facing)                                                                |
  | `message` (text)      | `message` with text                                                                                                |
  | `message` (thought)   | `thought` with text                                                                                                |
  | `tool_request`        | `tool_call` with `name, args, callId`                                                                              |
  | `tool_response`       | `tool_result` with `callId, result, isError`                                                                       |
  | `usage`               | `usage` (per-turn). Final usage gets `sessionLevel: true` flag set by caller after agent_end.                      |
  | `agent_end`           | `done` with accumulated summary (last text from `message` events)                                                  |
  | `error`               | `error` via classifyGeminiError                                                                                    |
- Stateless wrt accumulation — caller maintains `lastTextSummary` and `sessionUsageAcc` running totals.

**`classifyGeminiError(err): cnkAgentEvent`**
- Pattern table (extends current 3-kind classifier to claude.ts parity):
  | pattern                                                                          | kind               | retryable |
  | -------------------------------------------------------------------------------- | ------------------ | --------- |
  | RESOURCE_EXHAUSTED, "quota", "rate limit"                                        | `rate_limit`       | true (60s) |
  | UNAUTHENTICATED, "auth", "credential", "OAuth"                                   | `auth`             | false     |
  | "context window", "max tokens", "token limit"                                    | `context_overflow` | false     |
  | 5xx, "internal", "server error", "transient"                                     | `transient`        | true      |
  | default                                                                          | `unknown`          | false     |

### 4.3 Adapter `start()` flow

```
1. yield agent_init_started
2. cfg = buildCnkGeminiConfig(args)
3. await cfg.initialize()       — failures → agent_init_failed
4. await cfg.refreshAuth(LOGIN_WITH_GOOGLE)  — failures → agent_init_failed (likely 'auth')
5. session = new LegacyAgentSession({config: cfg})
6. yield agent_init_ok
7. stream = session.sendStream({message: {content: [{text: args.intent}]}})
8. for await (geminiEvt of stream):
   - if args.signal.aborted → session.abort(), yield error('cancelled'), return
   - cnkEvts = translateGeminiAgentEvent(geminiEvt, accumulator)
   - accumulate session usage totals + last text summary
   - for cnkEvt of cnkEvts:
     - if cnkEvt.type === 'done':
       - emit synthesized session-level usage event (sessionLevel: true, model, costUsd:0, serviceTier:'free-oauth', tokens summed)
       - emit done with summary
       - return
     - if cnkEvt.type === 'error':
       - emit error
       - return
     - else yield cnkEvt
9. on stream end without agent_end → yield error('stream ended without terminal', kind:'unknown')
```

### 4.4 Cancel semantics

`cancel()` calls `session.abort()` (not subprocess SIGTERM since there's no child). Spike confirmed `LegacyAgentSession.abort()` exists in protocol. Mid-stream abort: pending events drained, error('cancelled') emitted, return.

## 5. Data flow

```
caller (cnk dispatch) → adapter.start({cwd, model, intent, signal})
                          │
                          ├─ buildCnkGeminiConfig → new Config
                          ├─ cfg.initialize       (loads files, no IDE/hooks)
                          ├─ cfg.refreshAuth      (~/.gemini/oauth_creds.json)
                          └─ new LegacyAgentSession({config})
                                │
                                └─ sendStream(intent) → AsyncIterable<gemini AgentEvent>
                                       │
                                       ▼
                          translateGeminiAgentEvent (per-event)
                          + summary/usage accumulators (cross-event)
                                       │
                                       ▼
                          AsyncIterable<cnk AgentEvent>
```

State carried across translate calls (kept in adapter `start()` closure, not module-level):

```ts
type Acc = {
  lastTextSummary: string
  sessionInputTokens: number
  sessionOutputTokens: number
  sessionCachedTokens: number
  numTurns: number
  startedAt: number
  modelSeen: string | undefined
}
```

## 6. Error handling

Three error origins, three handling paths:

| origin                    | path                                                                 | result                              |
| ------------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| Config / auth init        | thrown from initialize/refreshAuth                                   | `agent_init_failed` with message    |
| Stream-level error event  | gemini AgentEvent of type `error`                                    | `error` via classifyGeminiError     |
| Thrown from `for await`   | `try/catch` around iteration                                         | `error` via classifyGeminiError     |
| User abort                | `args.signal.aborted` check inside loop + `session.abort()` on entry | `error` kind:`unknown` msg:`cancelled` |
| Stream ends, no agent_end | sentinel after iteration                                             | `error` kind:`unknown` msg:`stream ended without terminal` |

The cancellation path matches claude.ts:151-162: yield any in-flight `usage` events first so cost telemetry survives cancellation, then surface error and return.

LoopDetectionService output: when the SDK detects a loop, it raises `AgentExecutionStoppedError` (verified in core exports). Map to `error` kind:`unknown` retryable:false with message containing `loop detected`.

## 7. Testing

Mirror claude.ts test structure:

| test file                                          | covers                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `cnk/test/adapters/gemini.translate.test.ts`       | `translateGeminiAgentEvent` over sample events (text, thought, tool_request, tool_response, usage, agent_end). Use AgentEvent fixtures captured from spike. |
| `cnk/test/adapters/gemini.classify.test.ts`        | `classifyGeminiError` over each pattern row in §4.2.                                                          |
| `cnk/test/adapters/gemini.config.test.ts`          | `buildCnkGeminiConfig` produces Config with the locked field values (no MCP, no hooks, no skills, allowlist matches §3 row 4). |
| `cnk/test/adapters/gemini.adapter.test.ts`         | End-to-end with a mock LegacyAgentSession (inject via dependency seam). Cover: happy path → done; mid-stream error; abort; stream-end-without-terminal. |
| `cnk/test/adapters/gemini.live.test.ts` (skipped)  | Real-OAuth live run gated on `CNK_GEMINI_LIVE=1`. Calls actual API with cheap prompt to detect SDK shape regression on minor bumps. CI skips by default. |

Existing `gemini.ts` tests (parser, BoundedTextBuffer, terminateChildWithGrace) become obsolete with subprocess removal; delete them in the migration commit.

Coverage target: maintain ≥90% line coverage on `_gemini-internal/` modules (matches existing cnk adapter test density).

## 8. Migration / rollout

In-place replacement (no tier flag inside cnk). Sequence:

1. Add `@google/gemini-cli-core@0.41.2` exact-pin to `cnk/package.json` deps.
2. Author `cnk/src/adapters/types/gemini-cli-core.d.ts` typeshim (declare-only, no runtime).
3. Implement `_gemini-internal/{build-config,translate-event,classify-error}.ts` with TDD against fixtures captured from the spike (`/tmp/gemini-spike/spike3.mjs` output).
4. Rewrite `gemini.ts` thin orchestrator (~50 LOC: init → session → translate loop).
5. Update `cnk/test/adapters/gemini.*.test.ts` per §7.
6. Run notify-protocol smoke (`cnk/test/notify.smoke.test.ts` or equivalent) with kind=`gemini` confirming `data.summary` filled + `usage.model`/`usage.numTurns` present.
7. Delete subprocess-era code (`GeminiStreamJsonParser`, `BoundedTextBuffer`, `terminateChildWithGrace`, `waitForChildSpawn/Close`, NDJSON tests).

No feature flag, no parallel run. The subprocess CLI path was an MVP — we're replacing it, not preserving it.

## 9. Risks

| risk | mitigation |
| --- | --- |
| `@google/gemini-cli-core` minor bump breaks `Config` shape | Exact-pin (decision #12). Manual bump → run `gemini.live.test.ts` locally before commit. |
| `~/.gemini/oauth_creds.json` not present (user never ran `gemini`) | `refreshAuth` throws auth error → adapter emits `agent_init_failed` with `kind:'auth'` message including `"run 'gemini' once to authenticate"` hint. |
| Free tier quota exhausts mid-run | Stream raises RESOURCE_EXHAUSTED → classified as `rate_limit` → existing fallback ladder routes to claude/antigravity/opencode (CLAUDE.md ladder). |
| Memory autoload not disable-able cleanly | If no Config field disables it, override at runtime by setting a no-op `fileSystemService` for `~/.gemini/gemini.md`. Spike-time decision in implementation step 3. |
| Thinking config field name uncertain across versions | Resolved during impl step 3 via `cfg.contentGenerator.config` inspection. If unavailable on Config, set per-request via Turn options. Doc the chosen path inline. |
| `LegacyAgentSession` deprecated before bump | Migrate to `AgentSession` directly (same interface). Translator already targets the protocol-level `AgentEvent`, not Legacy specifics. |
| Spike-only confidence on Config field set | Step 3 of migration includes a 2-hour Config-field audit before the typeshim is written, against the 0.41.2 source. Anything required-but-missing surfaces as a build error, not a runtime one. |

## 10. Open questions (resolved during implementation, not blocking spec approval)

1. Exact field name to disable `~/.gemini/gemini.md` memory autoload — `disableMemoryV2`? `experimentalAutoMemory: false`? Custom `fileSystemService`?
2. Exact field path to set `thinkingConfig: { thinkingBudget: 0 }` on Config vs per-request.
3. Whether `coreTools` allowlist alone is sufficient or `excludeTools` complement is also needed (defense-in-depth).
4. Whether `LoopDetectionService` is auto-enabled when `enableAgents: true` only, or always-on with Config.

These are field-name / wiring details. The architectural shape is locked and validated by the spike.

## 11. Success criteria

After implementation, the notify-protocol smoke run with gemini agent must produce:

- `data.summary` non-empty (matches claude-code parity)
- `usage.model` populated (e.g. `gemini-2.5-flash`)
- `usage.serviceTier === 'free-oauth'`
- `usage.costUsd === 0`
- `usage.numTurns` present
- `usage.sessionLevel === true` on terminal usage event
- All existing tests in `cnk/test/adapters/gemini.*` pass; new live test (if `CNK_GEMINI_LIVE=1`) passes
- Net LOC on `gemini.ts` ≤ 300 (down from 600), counting new helpers separately

Quantitative target from spike data: input tokens reduce from 20299 → ~3-5K once GEMINI.md autoload is off and sysprompt is replaced with `CNK_AGENT_PROMPT`.
