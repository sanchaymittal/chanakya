# cnk OpenCode adapter — shape parity with claude.ts

**Date:** 2026-05-09
**Status:** Draft (final design — pre-implementation)
**Branch (proposed):** `fix/cnk-opencode-shape-parity`
**Spec file (this doc):** `docs/superpowers/specs/2026-05-09-cnk-opencode-shape-parity-design.md`
**Companion fixture:** `packages/daemon/tests/fixtures/oc-wire-spike-2026-05-09.jsonl`
**Spike script (kept for re-runs):** `packages/daemon/scripts/oc-wire-spike.mjs`
**Adapter under change:** `packages/daemon/src/adapters/opencode.ts` (444 LOC)
**Adapter ground truth:** `packages/daemon/src/adapters/claude.ts` (canonical token + event shape)

## 1. Problem

cnk dispatch on `agent: 'opencode'` works for the **outer** path (server boots, prompt fires, tool calls execute, files get written, tail hits a terminal event), but the AgentEvent stream emitted to `~/.cnk/subagents/<id>.jsonl` drops or mis-shapes most of the telemetry that downstream consumers (cost/health/UI tail/CE notifications) need:

| Field | claude.ts canonical shape | opencode adapter today | Outcome |
|---|---|---|---|
| `usage.inputTokens` | `result.usage.input_tokens` | `evt.properties.message.tokens.input` | **wire path wrong** — real wire is `properties.info.tokens.input` (per SDK type def + spike capture); never fires |
| `usage.outputTokens` | `result.usage.output_tokens` | same wrong path | never fires |
| `usage.cachedTokens` | `result.usage.cache_read_input_tokens` | `tokens.cached` (no such field) | never fires |
| `usage.cacheCreationInputTokens` | `result.usage.cache_creation_input_tokens` | unmapped | dropped |
| `usage.reasoningOutputTokens` | mapped from claude.ts | unmapped | dropped |
| `usage.sessionLevel` | `true` (single terminal event) | absent (per-message events; multiple) | drift |
| `usage.model` / `sessionId` / `costUsd` / `durationMs` / `stopReason` | mapped from claude.ts | unmapped | dropped |
| `done.summary` | last assistant text | `''` | empty |
| `error.kind` | typed from SDKMessage error | string-search on `err.message` | partial coverage |
| `DEFAULT_MODEL` | n/a | `opencode/hy3-preview-free` | retired upstream — `Model not found` at runtime |

The user-visible symptom is "opencode runs work but cost/usage/done.summary look broken." The user's stated bar (memory `feedback_normalize_to_claude_shape_no_corner_cutting_2026_05_09`) is: **"we use the standard provided by claude.ts and figure out how to get the token usage out of opencode. Instead of cutting corner, there must be something, we just need to figure it out."**

The wire spike below shows the SDK already emits everything we need — current adapter just reads the wrong path.

## 2. Wire reality (tier-2 spike capture, 2026-05-09)

Spike: `packages/daemon/scripts/oc-wire-spike.mjs` ran with `CNK_LIVE_OPENCODE_MODEL=opencode/minimax-m2.5-free`, captured 86 SSE events to `packages/daemon/tests/fixtures/oc-wire-spike-2026-05-09.jsonl`. Salient confirmations:

**1. Wire denormalises `sessionID` onto every event's `properties` root.**
The SDK type def (`@opencode-ai/sdk@1.14.31` `dist/gen/types.gen.d.ts`) declares `EventMessagePartUpdated.properties = { part, delta? }` with no top-level `sessionID`, but spike line 3 shows:

```json
{"type":"message.part.updated","properties":{"sessionID":"ses_…","part":{…},"time":…}}
```

`properties.sessionID` is present on every event we filter on (`message.updated`, `message.part.updated`, `session.updated`, `session.status`, `session.error`, `session.idle`). **Adapter L352 filter `evt?.properties?.sessionID !== sessionId` works at runtime; the type def lies.** Document this; do not change.

**2. `message.updated` carries `properties.info` (not `properties.message`).**
Spike line 49 (final assistant message):

```json
{
  "type":"message.updated",
  "properties":{
    "sessionID":"ses_…",
    "info":{
      "id":"msg_…","role":"assistant","sessionID":"ses_…",
      "modelID":"minimax-m2.5-free","providerID":"opencode",
      "cost":0,
      "tokens":{"total":26064,"input":124,"output":20,"reasoning":0,"cache":{"write":0,"read":25920}},
      "time":{"created":1778276088115,"completed":1778276089982},
      "finish":"stop",
      "path":{"cwd":"/private/var/folders/…","root":"/"},
      "mode":"build","agent":"build"
    }
  }
}
```

Adapter L412 reads `evt.properties.message.tokens` — wrong. Correct path is `properties.info.tokens.{input, output, reasoning, cache.{read, write}}`.

**3. Streaming chunks (`message.part.delta`) and side events exist; adapter drops them.**
Observed event types in spike: `server.connected`, `message.updated`, `message.part.updated`, `message.part.delta` (NEW), `session.updated`, `session.status`, `session.diff`, `session.idle`, `session.error`, `file.edited`, `file.watcher.updated`. Default-case in `translateEvent` drops the rest. Acceptable for now (see §6 D8 — defer streaming).

**4. Final tool part shape confirmed unchanged from current adapter assumptions.**
`message.part.updated` with `part.type === 'tool'` carries `part.callID`, `part.tool`, `part.state.status`, `part.state.input`, `part.state.output`. Existing adapter logic (lines 360-407) is correct; do not change.

## 3. Decisions

Decisions are locked. No further AskUserQuestion rounds before implementation. Per memory `feedback_make_decisions_final_review_only_2026_05_08` and `feedback_dont_re_validate_decided_choices_2026_05_08`.

### D1 — Per-session filter stays as-is
`evt?.properties?.sessionID !== sessionId` is correct at runtime despite type-def gap. Add a code comment citing this spec section and the spike fixture as ground truth.

### D2 — Fix `message.updated` payload path
`evt.properties.message.tokens` → `evt.properties.info` (the full `AssistantMessage`). All downstream mapping pulls from `info`.

### D3 — Emit ONE session-level usage at terminal (claude.ts pattern)
Match `claude.ts:340 buildSessionUsageFromResult` shape. Stop emitting per-`message.updated` usage events.

Mechanics:
- During SSE drain, **cache** the latest assistant `info` whenever a `message.updated` event fires with `info.role === 'assistant'`. Field: `lastAssistant: AssistantMessage | null`.
- On `session.idle`, before yielding `done`, build and yield ONE `usage` event with `sessionLevel: true` from `lastAssistant`.
- If no `lastAssistant` was ever seen (degenerate path — e.g. session.idle fires after session.error with no message), skip the usage event entirely.

### D4 — Token-shape mapping (claude.ts canonical)
| claude.ts field | source from `info` | notes |
|---|---|---|
| `inputTokens` | `info.tokens.input` | uncached delta — same semantics as `claude.usage.input_tokens` |
| `outputTokens` | `info.tokens.output` | |
| `cachedTokens` | `info.tokens.cache.read` | "cache READ" = "cached" (matches `cache_read_input_tokens`) |
| `cacheCreationInputTokens` | `info.tokens.cache.write` | "cache WRITE" = creation (matches `cache_creation_input_tokens`) |
| `reasoningOutputTokens` | `info.tokens.reasoning` | new field — was unmapped |
| `ephemeral5mInputTokens` / `ephemeral1hInputTokens` | `0` (unconditional) | OpenCode does not surface 5m/1h breakdown; mirror gemini.ts unconditional-zero pattern (memory `project_chanakya_cnk_gemini_token_normalization_2026_05_09`) |
| `model` | `${info.providerID}/${info.modelID}` | provider/model slash-format matches what callers pass via `args.model` |
| `sessionId` | `info.sessionID` | |
| `costUsd` | `info.cost` | 0 for free zen tier |
| `durationMs` | `info.time.completed - info.time.created` | only if `time.completed` defined |
| `durationApiMs` | `undefined` | OpenCode does not separate API vs wall — leave unset |
| `numTurns` | `1` | cnk dispatch = 1 logical turn from orchestrator's PoV |
| `stopReason` | `info.finish` | e.g. `"stop"`, `"length"`, `"tool"`, `"abort"` |
| `serviceTier` | `info.providerID` | `"opencode"` for zen, `"anthropic"` for direct, etc. — discriminator for cost reconciliation |
| `speed` / `serverToolUse` | `undefined` | not exposed by OpenCode SDK |
| `messageId` | `info.id` | (claude.ts skips this for session-level; we mirror) |

### D5 — `done.summary` harvests last assistant text
Currently `{ type: 'done', summary: '' }`. Replace with concatenated text-part content of the **final** assistant message.

**Implementation (locked, single approach — overwrite-not-append):** OpenCode emits each text part's `message.part.updated` with **cumulative** text (not delta-only). Spike fixture line 84 (final assistant text-part update for messageID `msg_e0983b933001eLuDr0MragxMRN`) carries `part.text === "\n\nDone."` directly — confirms `part.text` is the full current state on every part.updated, not an empty placeholder waiting for `message.part.delta` to fill in. Deltas are an additive streaming-UX channel, not the only carrier of text.

Mechanics:
- Add `textByPartId: Map<string, string>` (keyed by `part.id` / `prt_…`) and `partOrderByMessageId: Map<string, string[]>` (insertion-ordered list of partIDs per messageID) in `start()` scope.
- On every `message.part.updated` with `part.type === 'text'`: `textByPartId.set(part.id, part.text ?? '')`. On first sighting of a `partID`, append it to `partOrderByMessageId.get(part.messageID)`.
- Track `lastAssistantMessageId = info.id` whenever a `message.updated` with `role === 'assistant'` fires (latest such fires last per spike).
- On `session.idle`, build `summary` by concatenating `textByPartId.get(pid)` for `pid` in `partOrderByMessageId.get(lastAssistantMessageId) ?? []`, then `.trim()`.

Streaming `message.part.delta` events are NOT consumed for `done.summary` (D8 deferred).

### D6 — Typed error classification
Replace string-search in `classifyOpencodeError` with a switch on `error.name` from the typed `session.error.properties.error` union. Apply at the `session.error` translation site (`translateEvent` case `'session.error'`) AND in `classifyOpencodeError` for transport-throw shape (server boot, session.create, promptAsync rejections).

| `error.name` | `kind` | retryable | retryAfterMs |
|---|---|---|---|
| `ProviderAuthError` | `auth` | `false` | — |
| `MessageOutputLengthError` | `context_overflow` | `false` | — |
| `MessageAbortedError` (local cancel — `ac.signal.aborted`) | drop — outer cancel handler already emits `error: 'cancelled'` | — | — |
| `MessageAbortedError` (non-local — server/provider abort) | `unknown` with `message: 'aborted by server: ${error.data.message}'` (preserve provider reason) | `false` | — |
| `ApiError` (`statusCode === 401 \|\| 403`) | `auth` | `false` | — |
| `ApiError` (`statusCode === 429`) | `rate_limit` | `data.isRetryable ?? true` | parse `responseHeaders['retry-after']` (seconds → ms) or `60_000` default |
| `ApiError` (`statusCode >= 500`) | `transient` | `data.isRetryable ?? true` | — |
| `ApiError` (other) | `unknown` | `data.isRetryable ?? false` | — |
| `UnknownError` / fallthrough | `unknown` | `false` | — |

Keep the existing string-fallback path for non-typed thrown errors (e.g. fetch network errors) — string-search runs only when `err?.name` doesn't match a known typed shape.

### D7 — `DEFAULT_MODEL` bump
`opencode/hy3-preview-free` retired upstream (spike confirms `UnknownError: Model not found`). Bump to `opencode/minimax-m2.5-free` (validated working, free zen tier, `Model not found` regression closed). Update `DEFAULT_SUPPORTED_MODELS`:

```ts
const DEFAULT_MODEL = 'opencode/minimax-m2.5-free' // CI-allow-literal — free zen tier
const DEFAULT_SUPPORTED_MODELS = [
  'opencode/minimax-m2.5-free',    // free zen tier
  'opencode/minimax-m2.7',         // paid zen
  'opencode/claude-sonnet-4-6',    // paid zen / direct anthropic key
  'opencode/claude-haiku-4-5',     // paid zen
  'opencode/gpt-5.3-codex',        // paid zen
  'opencode/gemini-3.1-pro',       // paid zen
  'anthropic/claude-sonnet-4-6',   // direct anthropic key
  'openai/gpt-4.1',                // direct openai key
] as const
```

(Source-of-truth catalog query path — `client.config.providers()` — is documented in code comment for future re-bumps. Out of scope: dynamic catalog-driven model list; cnk explicitly enumerates a curated stable set.)

### D8 — Defer streaming chunks (`message.part.delta`)
The completed `message.part.updated` already carries the full text we need for `done.summary`. Streaming `delta` chunks would improve tail-UX but require state-machine work to dedupe against the eventual completion event. Defer to a follow-up. Document in spec §7 (out-of-scope) and add a one-line `// TODO: surface delta as `message` events for streaming UX (see §7)` in the default switch case.

### D9 — Test rebaseline
Existing `packages/daemon/tests/opencode-translate.test.ts` validates fixtures that don't match real wire (`properties.message.tokens`). Rewrite test fixtures to use captured spike payloads. Steps:
- Move spike output to `tests/fixtures/oc-wire-spike-2026-05-09.jsonl` (DONE).
- Rewrite affected test cases (`'message.updated with token stats → usage'`, `'message.updated without tokens → dropped'`, plus new tests for `info.role==='user'` (non-assistant, no usage) and `session.idle` triggering session-level usage emit) to use real-shape payloads.
- Add fixture-loader helper: read JSONL line N, return event.
- Add new tests:
  1. Final terminal usage shape — all D4 fields populated correctly from a captured `message.updated`.
  2. `done.summary` harvested from text parts of last assistant message.
  3. `MessageOutputLengthError` → `context_overflow`.
  4. `ApiError` 429 with `Retry-After: 30` header → `rate_limit`, `retryAfterMs: 30_000`.
  5. `ProviderAuthError` → `auth`.

LOC delta on test file: ~+120 / -40 (net +80).

### D10 — Live test additional assertions
`packages/daemon/tests/live-opencode.test.ts` currently asserts `agent_init_ok` + file-write only. Add post-fix:

```ts
const usage = events.find(e => e.event.type === 'usage' && e.event.sessionLevel)
expect(usage).toBeDefined()
expect(usage!.event.inputTokens).toBeGreaterThan(0)
expect(typeof usage!.event.cacheCreationInputTokens).toBe('number')
expect(typeof usage!.event.costUsd).toBe('number')
expect(usage!.event.model).toMatch(/^[a-z-]+\/[a-z0-9.\-]+$/i)
expect(usage!.event.stopReason).toBeTruthy()

const done = events.find(e => e.event.type === 'done')
expect(done!.event.summary.length).toBeGreaterThan(0)
```

This is the single most important regression-defence — without it, the next path-drift rides through silently (advisor flag).

## 4. Files touched

| File | Change | Approx LOC delta |
|---|---|---|
| `packages/daemon/src/adapters/opencode.ts` | translate path fix + final-info caching + done.summary harvest + typed errors + DEFAULT_MODEL bump | +120 / -25 |
| `packages/daemon/tests/opencode-translate.test.ts` | fixture-driven rewrite + new test cases | +120 / -40 |
| `packages/daemon/tests/live-opencode.test.ts` | terminal usage + done.summary assertions | +20 / -3 |
| `packages/daemon/tests/fixtures/oc-wire-spike-2026-05-09.jsonl` | NEW — captured wire fixture | +86 lines (data) |
| `packages/daemon/scripts/oc-wire-spike.mjs` | NEW — re-runnable spike script (kept for future re-baselines) | +60 |

**Total adapter delta:** ~+95 net on `opencode.ts` (444 → ~540 LOC). Within advisor's 80–120 LOC estimate.

## 5. Test plan

1. **Unit (vitest):**
   - `opencode-translate.test.ts` — all rewritten cases pass against fixture.
   - `vitest run packages/daemon/tests/opencode-translate.test.ts` green.
2. **Integration (vitest, no network):**
   - Construct fake SSE iterator from fixture lines, drive adapter via direct `translateEvent` calls + scope-state sim. Assert end-state: 1 `agent_init_ok`, ≥1 `tool_call`/`tool_result` pairs, exactly 1 `usage` (sessionLevel), 1 `done` with non-empty summary.
3. **Tier-2 live (manual, gated):**
   - `CNK_LIVE_SMOKE=1 npx vitest run packages/daemon/tests/live-opencode.test.ts` — green with the new assertions on at least the free model (`opencode/minimax-m2.5-free`).
   - One paid-zen run for cost-non-zero coverage if user requests (out of mandatory plan; cost ~<$0.01).
4. **Build / typecheck:**
   - `npm run -w @sanchaymittal/cnk build` clean, no `any`-typed escapes around the new typed-error switch.
5. **Regression:**
   - Full `npm run -w @sanchaymittal/cnk test` — 450/1-race-28/10-skip baseline preserved (per memory `project_chanakya_legacy_decom_shipped_2026_05_09`).

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| `lastAssistant` cache picks up a non-final message if `session.idle` fires before final `message.updated` | Spike confirms ordering: last `message.updated` (with `time.completed` set) precedes `session.idle` by ~3 events. Document; if violated in the wild, fall back to scanning text-parts even without a terminal `message.updated`. |
| `info.time.completed` undefined on partial completion | Guard `durationMs` with optional check; emit usage with `durationMs: undefined` rather than NaN. |
| Type-def vs runtime gap (sessionID denorm) regresses on SDK upgrade | Spec cites spike fixture as ground truth; CI re-runs spike on SDK bump (manual, documented). |
| Streaming users expect mid-run progress | Out of scope; tail still surfaces tool_call/tool_result/thought/message events as today; only token usage and summary are deferred to terminal. |
| New typed errors emerging in future SDK versions | Default fallthrough is `unknown` (non-retryable, conservative) — no crash; spec recommends widening switch on observation. |
| Fixture line indices are brittle if test re-orders | Helper indexes by event `id` not line number; tests select by id. |

## 7. Out of scope (explicit)

- **OpenCode SDK upgrade** (currently `^1.14.31`).
- **Server replacement / direct provider calls** — keep `createOpencodeServer`.
- **`message.part.delta` streaming UX** — D8 deferred.
- **MCP / CLI / dispatch.ts wiring** — adapter-agnostic per memory `reference_cnk_cli_vs_mcp_consumer_choice_2026_05_09`.
- **Dynamic model catalog** — keep curated `DEFAULT_SUPPORTED_MODELS`.
- **Permission gate changes** — `permissionGates()` already correct (memory `reference_opencode_sdk_headless_permission_gates`).
- **AbortController/server lifecycle** — already solid (PR #372 history + current adapter L88-100, L277-290).
- **Cross-adapter telemetry schema changes** — `AgentEvent.usage` shape is already defined at `packages/daemon/src/adapter.ts:21-50` and accepts every field this spec maps; no schema delta needed.

## 8. Success criteria

- All 5 silent-data-loss bugs (token path, cacheCreation, reasoning, costUsd, durationMs) closed.
- `done.summary` carries last assistant text on success.
- `usage` event matches claude.ts canonical shape including `sessionLevel: true`.
- Typed errors classified by `error.name` (4 subclasses + ApiError sub-classification).
- `DEFAULT_MODEL` runs without `Model not found`.
- Live test asserts terminal usage + summary; passes on `opencode/minimax-m2.5-free`.
- Build green, baseline tests preserved (450/1-race-28/10-skip).

## 9. Implementation cadence (post-approval)

Follow PR #391 / PR #394 inline-fix pattern. One PR, one branch (`fix/cnk-opencode-shape-parity`). Subagent-driven dispatch for ≥80 LOC + multi-file work (memory `reference_subagent_driven_inline_threshold_2026_05_08`). Brief constraints: scope to `packages/daemon/src/adapters/opencode.ts` + `packages/daemon/tests/opencode-translate.test.ts` + `packages/daemon/tests/live-opencode.test.ts` + `packages/daemon/tests/fixtures/`. No edits to other adapters, daemon, or root configs.

Sequence:
1. TDD red — add new test cases against fixture; confirm fail.
2. Adapter fix — translate path + final-info caching + done.summary + DEFAULT_MODEL bump (one commit).
3. Typed errors — switch on `error.name` (one commit).
4. Live test assertions (one commit).
5. Build + full test (435+ adapter); push; open PR.
6. `/code-review:code-review` then merge.

Estimated wall: ~30-45 minutes inline, ~60 minutes if subagent-dispatched. No spec revision expected post-write — wire is captured, decisions are locked.
