# cnk Codex Adapter Shape-Parity Design

Date: 2026-05-09
Status: DESIGN
Branch: `fix/cnk-codex-shape-parity`
Sibling specs: `2026-05-09-cnk-opencode-shape-parity-design.md`, `2026-05-09-cnk-antigravity-cost-parity-design.md`

## §1 Problem

`packages/daemon/src/adapters/codex.ts:361-369` emits per-turn `usage` AgentEvents with only **4 fields** (`type`, `inputTokens`, `outputTokens`, `cachedTokens`). Two defects:

1. **Missing terminal session-level aggregate.** Other production adapters (claude / opencode / gemini / antigravity) emit ONE `sessionLevel:true` usage event before `done` carrying `model`, `sessionId`, `costUsd`, `durationMs`, `numTurns`, `serviceTier`, full cache breakdown. Codex emits ZERO session-level events. Downstream consumers filter via `if (evt.type === 'usage' && evt.sessionLevel)` (e.g. `gemini.ts:371`) — codex events are invisible to that filter.

2. **Silent data-loss in per-turn translation.** Codex SDK `Usage` type (per `node_modules/@openai/codex-sdk/dist/index.d.ts`) carries 4 fields:
   ```ts
   type Usage = {
     input_tokens: number;
     cached_input_tokens: number;
     output_tokens: number;
     reasoning_output_tokens: number;  // ← currently DROPPED by codex.ts:361-369
   };
   ```
   Adapter forwards 3/4 — `reasoning_output_tokens` is silently discarded.

## §2 Canonical reference (claude.ts)

`AgentEvent.usage` schema = `packages/daemon/src/adapter.ts:29-50`. Canonical builder = `claude.ts:340-367` `buildSessionUsageFromResult`. Pattern:

- ONE `sessionLevel:true` event emitted just before terminal `done`/`error`
- Fields populated when upstream exposes them; zero-fill cache breakdown when not exposed (gemini/opencode pattern)
- Per-message/per-turn usage events MAY be kept for telemetry but MUST NOT carry `sessionLevel:true`

## §3 Codex SDK surface

`@openai/codex-sdk` ThreadEvent stream (verified empirically against `node_modules/@openai/codex-sdk/dist/index.d.ts`):

| Event | Carries |
|---|---|
| `thread.started` | `thread_id: string` |
| `turn.started` | (no fields beyond `type`) |
| `turn.completed` | `usage: Usage` (4 token fields, see §1) |
| `turn.failed` | `error: ThreadError` |
| `item.completed` | per-item payload (text / tool / reasoning) |
| `error` | `message: string` |

Adapter-known context (not from SSE):
- `args.model` — passed to `codex.startThread({model})` at codex.ts:135-141; reflected back in session-level event
- Wall-clock startMs at `runStreamed()` call; endMs at terminal-event emission

**NOT available from Codex SDK:**
- `costUsd` — Codex SDK does not expose pricing; mirror gemini pattern `costUsd: 0`
- `serviceTier` — Codex SDK does not expose subscription tier; use literal `'codex'` (mirrors gemini's `'free-oauth'` / antigravity's `'antigravity-estimate'`)
- `cacheCreationInputTokens`, `ephemeral5m/1hInputTokens` — not in SDK; zero-fill (gemini pattern)
- `durationApiMs` — not separable from wall-clock; omit (claude-only field)
- `speed`, `serverToolUse`, `stopReason` — claude-SDK-specific, omit
- `messageId` — per spec mirror claude/opencode skip on session-level

## §4 Design

### §4.1 Per-turn usage event (KEEP for telemetry)

Update `translateThreadEvent` `turn.completed` branch (codex.ts:361-369) to forward all 4 SDK fields without `sessionLevel`:

```ts
case 'turn.completed': {
  const usage = (e.usage as Record<string, unknown> | undefined) ?? {}
  return {
    type: 'usage',
    inputTokens:           Number(usage.input_tokens ?? 0),
    outputTokens:          Number(usage.output_tokens ?? 0),
    cachedTokens:          Number(usage.cached_input_tokens ?? 0),
    reasoningOutputTokens: Number(usage.reasoning_output_tokens ?? 0),
  }
}
```

Rationale: closes silent-data-loss defect §1.2. No `sessionLevel` flag — these are per-turn telemetry events.

### §4.2 Session-level aggregate (NEW)

Introduce session state in the `start()` method (mirroring `gemini.ts:128-130` `TranslatorState` and `opencode.ts:128-130` session-state pattern):

```ts
const session = {
  sessionId: undefined as string | undefined,   // from thread.started.thread_id
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  reasoningOutputTokens: 0,
  numTurns: 0,
  startMs: Date.now(),
}
```

Hook points:
- `thread.started` event (codex.ts:230-231): capture `e.thread_id` into `session.sessionId` BEFORE translating to `thought`
- `turn.completed` event: increment `session.numTurns++` and accumulate token totals from `e.usage`
- Stream-end (codex.ts:191-193 synthesized `done` path AND post-`done`/`error` exits): emit ONE `sessionLevel:true` usage event BEFORE the terminal event

Build via new exported function `buildCodexSessionUsage` (mirrors `buildSessionUsageFromResult` / `buildSessionUsageFromAssistantMessage` / `buildSessionUsage`):

```ts
export function buildCodexSessionUsage(
  session: CodexSessionState,
  model: string | undefined,
): Extract<AgentEvent, { type: 'usage' }> {
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens:              session.inputTokens,
    outputTokens:             session.outputTokens,
    cachedTokens:             session.cachedTokens,
    cacheCreationInputTokens: 0,    // codex does not expose
    ephemeral5mInputTokens:   0,    // codex does not expose
    ephemeral1hInputTokens:   0,    // codex does not expose
    reasoningOutputTokens:    session.reasoningOutputTokens,
    model,
    sessionId:                session.sessionId,
    costUsd:                  0,    // codex SDK does not expose pricing
    durationMs:               Date.now() - session.startMs,
    numTurns:                 session.numTurns,
    serviceTier:              'codex',
  }
}
```

### §4.3 Emission order (terminal handling)

Mirror opencode (`opencode.ts:277-285`) and antigravity (`antigravity.ts:202-224`) pattern: session-level usage event emitted BEFORE the terminal `done`/`error`.

Affected paths in `start()`:

1. **Normal stream end** (`codex.ts:191-193`): emit session-level usage, THEN synthesize `done`
2. **Explicit `done`/`error` from translateThreadEvent** (`codex.ts:182`): emit session-level usage BEFORE the translated terminal event — wrap inside the `for (const e of events)` loop with a check
3. **Cancelled-mid-stream** (`codex.ts:188-189`): emit session-level usage before the cancelled-error
4. **Caught exception path** (`codex.ts:195-198`): emit session-level usage before `classifyCodexError(err)`
5. **Pre-cancel-flush path** (`codex.ts:168-178`): existing per-turn usage flush stays; ALSO emit session-level usage before the cancelled-error

Idempotency guard: a `sessionUsageEmitted: boolean` flag on the session state prevents double-emit if multiple terminal paths hit (mirrors antigravity.ts:201-206 `usageEmitted` flag).

### §4.4 Trust-boundary for thread_id

`thread.started.thread_id` arrives over an SDK boundary; cast and validate `typeof e.thread_id === 'string'` before assigning to `session.sessionId` (mirrors claude.ts:357 `typeof m.session_id === 'string'`). Empty-string treated as `undefined`.

## §5 Field map

| Field | Per-turn (§4.1) | Session-level (§4.2) | Source |
|---|---|---|---|
| type | `'usage'` | `'usage'` | constant |
| sessionLevel | (absent) | `true` | constant |
| inputTokens | per-turn | sum across turns | `Usage.input_tokens` |
| outputTokens | per-turn | sum across turns | `Usage.output_tokens` |
| cachedTokens | per-turn | sum across turns | `Usage.cached_input_tokens` |
| reasoningOutputTokens | per-turn | sum across turns | `Usage.reasoning_output_tokens` |
| cacheCreationInputTokens | (absent) | `0` | not exposed |
| ephemeral5mInputTokens | (absent) | `0` | not exposed |
| ephemeral1hInputTokens | (absent) | `0` | not exposed |
| model | (absent) | `args.model` | adapter input |
| sessionId | (absent) | `thread.started.thread_id` | SDK event |
| costUsd | (absent) | `0` | not exposed |
| durationMs | (absent) | `Date.now() - startMs` | wall-clock |
| numTurns | (absent) | count of `turn.completed` | adapter accumulator |
| serviceTier | (absent) | `'codex'` | constant literal |

## §6 Tests

Unit tests in `packages/daemon/tests/codex-translate.test.ts` (extend existing file):

- **D1**: `turn.completed` translates 4 fields including `reasoning_output_tokens` → `reasoningOutputTokens`
- **D2**: per-turn `usage` event must NOT carry `sessionLevel`
- **D3**: `buildCodexSessionUsage` returns `sessionLevel: true`
- **D4**: `buildCodexSessionUsage` aggregates inputTokens/outputTokens/cachedTokens/reasoningOutputTokens correctly across N turns
- **D5**: `buildCodexSessionUsage` populates `sessionId` from session state when string
- **D6**: `buildCodexSessionUsage` `sessionId === undefined` when state.sessionId is empty string
- **D7**: `buildCodexSessionUsage` uses `costUsd: 0`, `serviceTier: 'codex'`, zero-fill cache breakdown
- **D8**: `buildCodexSessionUsage` `numTurns` matches state counter
- **D9**: `buildCodexSessionUsage` `durationMs` is non-negative number

Integration tests in `packages/daemon/tests/codex-adapter.test.ts` (or new file mirroring `antigravity-adapter.test.ts`):

- **D10**: end-to-end stream with mocked SDK emits per-turn usage events FOLLOWED BY one `sessionLevel:true` event BEFORE `done`
- **D11**: cancelled-mid-stream path emits session-level usage before cancelled-error
- **D12**: turn.failed path emits session-level usage before error
- **D13**: idempotency — only ONE session-level usage event regardless of terminal path

Live-tier (gated by `CNK_LIVE_SMOKE=1`, mirror `live-antigravity.test.ts`):

- **D14**: live codex run emits session-level usage with non-zero numTurns + sessionId + valid durationMs

## §7 Risks

- **Breaking existing per-turn consumers**: per-turn shape gains `reasoningOutputTokens` field (additive, safe). No `sessionLevel` added to per-turn (was absent already).
- **Stream-end double-emit**: existing `cancel-flush` at codex.ts:168-178 yields per-turn usage events from in-flight events. Add the session-level emission AFTER that flush completes, guarded by `sessionUsageEmitted` flag.
- **Empty-session edge case**: if `thread.started` arrives but `runStreamed` errors before any `turn.completed`, session-level event still emits with all zero token counts + `numTurns: 0`. Acceptable — mirrors antigravity's init-failed path which suppresses (`acc.turns === 0` → return early). For codex, prefer **emit even with zero turns** if `sessionId` was captured (gives consumers signal that session existed); suppress only if no `thread.started` ever arrived.
- **classifyCodexError path**: §4.3.4 must still classify upstream errors correctly; session-level emit happens BEFORE classify-and-yield to preserve error-as-terminal semantics.

## §8 LOC estimate

~70-90 LOC delta on `codex.ts` (existing 392 LOC):
- +1 line: `reasoning_output_tokens` per-turn field
- ~25 lines: session state + `buildCodexSessionUsage` exported function
- ~30 lines: emit hooks at 5 terminal paths + idempotency flag
- ~10 lines: `thread.started` thread_id capture

~+150 LOC tests delta (D1-D14 above; D14 gated).

## §9 Out of scope

- Codex SDK `Turn.usage` (the `RunResult` field at type-defs:end-of-`Turn`) — only relevant for `run()` (non-streaming) callers; cnk uses `runStreamed()`. Document in code comment but no implementation.
- `costUsd` derivation from token counts × OpenAI rate card — would require model→price table out-of-scope per gemini precedent (`costUsd: 0`).
- `serviceTier` finer-grained ('codex-chatgpt' / 'codex-api') — requires probing auth state; defer until consumers ask.
