# cnk gemini adapter — subprocess parser harvest design

**Status:** draft, awaiting review (rev 2 — pivoted from SDK migration to subprocess+harvest)
**Date:** 2026-05-08
**Owner:** sanchaymittal
**Targets:** `cnk/src/adapters/gemini.ts`

## 1. Motivation

The notify-protocol smoke run on 2026-05-08 confirmed the gemini adapter ships partial telemetry:

| field            | claude-code | gemini                       |
| ---------------- | ----------- | ---------------------------- |
| `data.summary`   | filled      | empty                        |
| `usage.costUsd`  | $0.04999    | absent                       |
| `usage.model`    | present     | absent                       |
| `usage.numTurns` | present     | absent                       |
| input tokens     | 3           | 20299 (sysprompt + autoload) |

The current adapter wraps the `gemini` CLI via `spawn() + --output-format stream-json`. An earlier rev of this spec proposed migrating to in-process `@google/gemini-cli-core` for richer events. That direction was rejected on the basis that:

1. `@google/gemini-cli-core` is published on npm but is **not Google's documented public surface** — `"types": null`, `"exports": null`, no documentation site coverage. It's the engine *behind* the CLI binary, treated as internal.
2. Google's documented programmatic interface is the subprocess CLI itself. Per `geminicli.com/docs/cli/headless/`: "Headless mode is triggered when the CLI is run in a non-TTY environment or when providing a query with the `-p` flag." `--output-format stream-json` returns "newline-delimited JSON events" with `init`, `message`, `tool_use`, `tool_result`, `error`, **`result` — Final outcome with aggregated statistics and per-model token usage breakdowns**.
3. A clean public SDK exists in source (`packages/sdk/` in github.com/google-gemini/gemini-cli, `@google/gemini-cli-sdk`, polished `GeminiCliAgent` class with `session().sendStream()`, custom tools via `tool()` helper) but **is not yet published to npm** — version `0.42.0-nightly` only in source. Future migration to that SDK once it ships will be cleaner than adopting the internal core today.

Empirical capture from `gemini -p "..." --output-format stream-json --yolo` on local 0.38.1 binary (one-turn prompt, gemini 0.38.1):

```json
{"type":"init","timestamp":"...","session_id":"ce4bea20-...","model":"auto-gemini-3"}
{"type":"message","timestamp":"...","role":"user","content":"..."}
{"type":"message","timestamp":"...","role":"assistant","content":"pong-from-cap","delta":true}
{"type":"result","timestamp":"...","status":"success","stats":{
  "total_tokens":20884,"input_tokens":20299,"output_tokens":33,"cached":0,
  "input":20299,"duration_ms":5883,"tool_calls":0,
  "models":{
    "gemini-2.5-flash-lite":{"total_tokens":857,"input_tokens":761,"output_tokens":28,"cached":0,"input":761},
    "gemini-3-flash-preview":{"total_tokens":20027,"input_tokens":19538,"output_tokens":5,"cached":0,"input":19538}
  }
}}
```

Current parser (`gemini.ts:413`) reads only `stats.total_tokens/input_tokens/output_tokens/cached` and drops everything else.

Goal: bring telemetry parity with claude.ts (populated `done.summary`, `usage.model`, `usage.sessionId`, `usage.durationMs`, `usage.numTurns`, structured `serviceTier` marker, populated cost) by harvesting fields the documented public surface already emits — without leaving Google's documented surface.

## 2. Non-goals

- No SDK migration — neither `@google/gemini-cli-core` (internal) nor `@google/gemini-cli-sdk` (not yet on npm).
- No reduction of input-token sysprompt overhead. The 20299-input-token floor lives in the gemini CLI binary's default sysprompt + GEMINI.md autoload. The adapter cannot remove it without leaving the public surface. Document as known limitation; revisit when `@google/gemini-cli-sdk` ships and exposes `instructions:` override.
- No thinking-budget control. CLI 0.38.1 exposes no flag; revisit when public SDK ships.
- No new agent / auth variant. Single OAuth-from-cache path stays.
- No pricing-table compute. Free-tier OAuth = `costUsd: 0`. Paid-tier compute deferred until an API-key adapter exists.

## 3. Decisions (locked)

| # | Decision                       | Choice                                                                                                                                                                                                                                                                                                                                       |
| - | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Transport                      | Keep subprocess `spawn('gemini', ['--output-format', 'stream-json', '--yolo', ...])`. Public documented surface, doc-stable.                                                                                                                                                                                                                |
| 2 | Parser harvest from `init`     | Capture `session_id` + `model` (model is often a router alias like `auto-gemini-3` — keep verbatim).                                                                                                                                                                                                                                        |
| 3 | Parser harvest from `result`   | Capture `stats.duration_ms`, `stats.tool_calls`, `stats.models{}` per-model breakdown, `stats.input/total_tokens/cached`. Pick primary model from `stats.models` as the entry with the largest `input_tokens` (matches "main model" semantics — router fallback models have small token counts).                                            |
| 4 | Summary source                 | Accumulate `message` events with `role: 'assistant'`. Last assistant `content` value before `result` becomes `done.summary`. Handles both `delta: true` (streaming) and final non-delta forms.                                                                                                                                              |
| 5 | Cost field                     | `usage.costUsd: 0` + `usage.serviceTier: 'free-oauth'` marker. OAuth-from-cache free tier emits $0 until quota; quota exhaustion already classified as `error.kind: 'rate_limit'` in existing classifier.                                                                                                                                  |
| 6 | Session-level usage event      | After `result` event arrives, emit ONE final `usage` event with `sessionLevel: true` carrying all harvested fields. Mirror claude.ts shape.                                                                                                                                                                                                 |
| 7 | Backwards compat               | All new fields are *additive* on the cnk `AgentEvent` `usage` type (already optional in cnk's `AgentEvent` discriminated union — claude.ts uses the same fields). No breaking changes to consumers.                                                                                                                                          |
| 8 | Sysprompt overhead (20K tokens) | Accept as known limitation. Document in §9 risk row + `usage.serviceTier: 'free-oauth'` marker tells consumers "this is the CLI default tier, expect ~20K input baseline." Future SDK migration closes this gap.                                                                                                                          |
| 9 | Tool allowlist                 | Pass `--allowed-tools read_file write_file glob grep_search replace run_shell_command` (deprecated flag per CLI 0.38.1 help, but functional and the only allowlist surface short of the Policy Engine). Doc CLI's Policy Engine as the future migration if the deprecation lands. Today: keep `--yolo` with `--allowed-tools` as defense-in-depth. |
| 10 | Thinking control               | None at adapter layer. Doc that thinking is on by default in the CLI 0.38.1+ binary; revisit when public SDK lands or a CLI flag appears.                                                                                                                                                                                                  |
| 11 | Adapter LOC target             | 600 → ~680 net. New harvest types +30 LOC, translator builder +60 LOC, helpers (`buildSessionUsage`, `pickPrimaryModel`) +30 LOC, wiring +5. No restructure, no file split.                                                                                                                                                              |

## 4. Architecture

### 4.1 File layout (unchanged)

`cnk/src/adapters/gemini.ts` stays one file. Existing exports preserved (`GeminiAgentAdapter`, `translateGeminiEvent`, `BoundedTextBuffer`, `terminateChildWithGrace`).

### 4.2 Type updates

Extend the parser-internal types to cover the harvested shape:

```ts
interface GeminiInitEvent {
  type: 'init'
  session_id: string
  model?: string
  timestamp?: string
}

interface GeminiMessageEvent {
  type: 'message'
  role: 'user' | 'assistant' | 'system'
  content: string
  delta?: boolean
  timestamp?: string
}

interface GeminiResultEvent {
  type: 'result'
  status: string
  timestamp?: string
  stats?: {
    total_tokens?: number
    input_tokens?: number
    output_tokens?: number
    cached?: number
    input?: number
    duration_ms?: number          // NEW harvest
    tool_calls?: number           // NEW harvest
    models?: Record<string, {     // NEW harvest
      total_tokens?: number
      input_tokens?: number
      output_tokens?: number
      cached?: number
      input?: number
    }>
  }
}
```

### 4.3 Translator state machine

`translateGeminiEvent` becomes stateful (closure-scoped, not module-global). Replace the current pure-function shape with a builder:

```ts
function makeGeminiTranslator(): {
  translate(raw: unknown): AgentEvent[]
}
```

State carried across translate calls:

```ts
type TranslatorState = {
  sessionId?: string
  modelFromInit?: string
  lastAssistantText: string   // accumulated; final non-empty value is summary
}
```

Per-event translation table:

| stream-json event           | state mutation                                                         | yielded cnk events                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `init`                      | `sessionId = raw.session_id; modelFromInit = raw.model`                | none (init metadata; surfaces in final usage event)                                                                              |
| `message` role:user         | none                                                                   | none (echo)                                                                                                                     |
| `message` role:assistant    | `lastAssistantText = raw.content` (overwrite — accumulator semantics: each delta replaces prior partial; final non-delta supersedes) | `[{type:'message', text:raw.content}]` for the consumer (UI streaming)                                                          |
| `message` role:system       | none                                                                   | `[{type:'thought', text:raw.content}]`                                                                                          |
| `tool_use`                  | none                                                                   | `[{type:'tool_call', name, args, callId}]`                                                                                       |
| `tool_result`               | none                                                                   | `[{type:'tool_result', callId, result:{status,output,error?}}]`                                                                  |
| `result` status='success'   | none                                                                   | `[buildSessionUsage(state, raw.stats), {type:'done', summary: state.lastAssistantText}]`                                         |
| `result` status≠'success'   | none                                                                   | `[buildSessionUsage(state, raw.stats), buildErrorEvent('gemini result status='+status)]`                                         |
| `error`                     | none                                                                   | `[buildErrorEvent(raw.message ?? 'gemini error', raw)]`                                                                          |

### 4.4 buildSessionUsage helper

```ts
function buildSessionUsage(
  state: TranslatorState,
  stats: GeminiResultEvent['stats'],
): AgentEvent {
  const models = stats?.models ?? {}
  const primaryModel = pickPrimaryModel(models, state.modelFromInit)
  return {
    type: 'usage',
    sessionLevel: true,
    inputTokens: toTokenCount(stats?.input_tokens),
    outputTokens: toTokenCount(stats?.output_tokens),
    cachedTokens: toTokenCount(stats?.cached),
    durationMs: typeof stats?.duration_ms === 'number' ? stats.duration_ms : undefined,
    numTurns: typeof stats?.tool_calls === 'number' ? stats.tool_calls : undefined,
    model: primaryModel ?? state.modelFromInit,
    sessionId: state.sessionId,
    costUsd: 0,
    serviceTier: 'free-oauth',
  }
}

function pickPrimaryModel(
  models: Record<string, { input_tokens?: number }>,
  fallback?: string,
): string | undefined {
  const entries = Object.entries(models)
  if (entries.length === 0) return fallback
  return entries.reduce(
    (best, [name, m]) =>
      (m.input_tokens ?? 0) > (best.tokens ?? -1) ? { name, tokens: m.input_tokens ?? 0 } : best,
    { name: undefined as string | undefined, tokens: -1 },
  ).name
}
```

### 4.5 Adapter `start()` changes

Wire the translator builder into `GeminiAgentAdapter.start()`:

```ts
const translator = makeGeminiTranslator()
const parser = new GeminiStreamJsonParser(
  (raw) => {
    if (terminalQueued) return
    const translated = translator.translate(raw)
    for (const evt of translated) {
      if (evt.type === 'done') { sawResult = true; terminalQueued = true }
      else if (evt.type === 'error') { terminalQueued = true }
      queue.push(evt)
    }
    if (terminalQueued) queue.end()
  },
  ...
)
```

Spawn args extend with `--allowed-tools`:

```ts
const spawnArgs = [
  '--output-format', 'stream-json',
  '--yolo',
  '--allowed-tools', 'read_file', 'write_file', 'glob', 'grep_search', 'replace', 'run_shell_command',
]
```

(yargs accepts `--allowed-tools a b c` for array flags per the CLI help.)

### 4.6 Cancel semantics (unchanged)

`cancel()` calls `terminateChildWithGrace(child)` (SIGTERM → 5s grace → SIGKILL). The cancel-while-result-event-pulled race (claude.ts:151-162 pattern) does not apply here — gemini stream-json is one-shot per process, not multi-message-with-mid-stream-cancel.

## 5. Data flow

```
gemini -p "<intent>" --output-format stream-json --yolo --allowed-tools ...
  │
  ├─ stdout NDJSON
  │     │
  │     ▼
  │  GeminiStreamJsonParser (line buffer, brace-recover, JSON.parse)
  │     │
  │     ▼
  │  translator.translate(rawEvent) → cnkEvent[]
  │     ↑ TranslatorState (sessionId, modelFromInit, lastAssistantText)
  │     │
  │     ▼
  │  AsyncQueue<cnkEvent>
  │     │
  │     ▼
  │  GeminiAgentAdapter.start() yields → caller
  │
  └─ stderr → BoundedTextBuffer (1MB cap; promoted to error on exit≠0)
```

## 6. Error handling (additions)

| origin                            | handling                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| `result` event w/ status≠'success' | `buildSessionUsage` runs first (preserve telemetry on partial failure), then error event yielded.   |
| `result` event entirely absent    | Existing path: child exit code 0 + no `sawResult` → emit synthetic `done.summary:''`. Replace with  `done.summary: state.lastAssistantText` if any assistant text accumulated, else `''`. |
| Parse errors                      | Existing path unchanged.                                                                            |

## 7. Testing

Update existing test files; add fixtures from the captured `result` event:

| test file                                          | covers                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `cnk/test/adapters/gemini.translate.test.ts`       | New `makeGeminiTranslator()` + `translate()` over fixtures: init→state set; assistant deltas accumulate; result event extracts duration/tool_calls/models{}; primary-model picker prefers largest-input-tokens entry; terminal `done.summary` carries last assistant text. |
| `cnk/test/adapters/gemini.usage.test.ts` (NEW)     | `buildSessionUsage` + `pickPrimaryModel` table tests. Cover: empty models{}, single model, multi-model, missing input_tokens, fallback to init.model.                                                                                                                                |
| `cnk/test/adapters/gemini.adapter.test.ts`         | End-to-end: feed mock `--output-format stream-json` lines through a fake child stdout; assert final usage event has model, sessionId, durationMs, numTurns, costUsd:0, serviceTier:'free-oauth', sessionLevel:true. Cover error result + missing result event paths.                |
| `cnk/test/adapters/gemini.parser.test.ts` (existing) | Keep — parser logic unchanged.                                                                                |

Live test: optional `cnk/test/adapters/gemini.live.test.ts` skipped unless `CNK_GEMINI_LIVE=1`. Spawns real `gemini` binary against a cheap prompt; asserts the captured event shape still matches our parser. Catches stream-json shape drift on CLI bumps (low frequency, but cheap insurance — the CLI's stream-json shape is the only contract we depend on).

Coverage target: maintain ≥90% line coverage on `gemini.ts`.

## 8. Migration / rollout

In-place edit on `cnk/src/adapters/gemini.ts`. No new files, no new deps. Sequence:

1. Extend `GeminiInitEvent` + `GeminiResultEvent` types with new fields (§4.2).
2. Refactor `translateGeminiEvent` → `makeGeminiTranslator()` builder w/ state (§4.3).
3. Add `buildSessionUsage` + `pickPrimaryModel` helpers (§4.4).
4. Wire builder into `GeminiAgentAdapter.start()` (§4.5).
5. Add `--allowed-tools` to spawn args (§4.5).
6. Update tests + add fixtures from captured `result` event (§7).
7. Run notify-protocol smoke test with kind=`gemini`; confirm `data.summary` filled, `usage.model`/`usage.sessionId`/`usage.numTurns`/`usage.durationMs` populated, `usage.serviceTier === 'free-oauth'`.
8. Doc the input-token-overhead known limitation in `cnk/README.md` or adjacent agent-comparison doc.

No feature flag — additive change, fully backwards-compatible at the cnk AgentEvent boundary.

## 9. Risks

| risk | mitigation |
| --- | --- |
| Stream-json shape drift on gemini CLI minor bumps | `cnk/test/adapters/gemini.live.test.ts` (opt-in via `CNK_GEMINI_LIVE=1`) catches drift. Parser already tolerates unknown event types (returns `[]`). New harvest fields (`stats.duration_ms`, `stats.tool_calls`, `stats.models`) are read with `typeof === 'number'` / `Record<>` guards — missing fields degrade to `undefined`, not crash. |
| `--allowed-tools` flag deprecation lands before fix | Migrate to `--policy <file>` per the deprecation note. Track via the live test fixture refresh. CLI help today still accepts `--allowed-tools` so no immediate action. |
| `gemini` binary not installed on user's PATH | Existing path: `spawn` ENOENT → `agent_init_failed`. No regression. |
| Last assistant text accumulator races deltas wrong | Translator overwrites on each `assistant` message — last-write-wins. Empirically deltas are emitted in order; if a non-delta `final` form exists, it would be the last and would win. Unit test covers both. |
| Per-model breakdown empty (some prompts route to one model) | `pickPrimaryModel` falls back to `init.model`. If both empty, `usage.model` undefined — matches claude.ts behavior on the same edge. |
| 20K input-token overhead unfixable in adapter | Documented as known limitation §2. User-side workaround: `~/.gemini/gemini.md` empty file. SDK migration is the structural fix when `@google/gemini-cli-sdk` ships. |
| User's local CLI is older (e.g. 0.36) without `tool_calls`/`models` | Harvest helpers degrade to `undefined`. Parser does not crash. Telemetry parity partial on old binaries; full on 0.38+. Doc minimum supported version. |

## 10. Open questions (resolved during implementation)

1. Whether `--allowed-tools` array flag passes through yargs as separate args or comma-separated — verify with `gemini --allowed-tools a b -p "..."` smoke before committing the spawn-args change.
2. Whether per-model `models{}` is always populated post-0.38 or only when routing fires (single-model runs may emit empty `{}`). Resolved by mock fixtures + one live run.
3. Whether `tool_calls` count in `result.stats` matches claude.ts `numTurns` semantically (it should — both count tool dispatches per session) or off-by-one. Empirical verification against a multi-tool prompt during impl step 6.

## 11. Success criteria

After implementation, the notify-protocol smoke run with gemini agent must produce:

- `data.summary` non-empty (matches claude-code parity)
- `usage.model` populated (concrete model name from `stats.models{}` primary, fallback to `init.model`)
- `usage.sessionId` populated (from `init.session_id`)
- `usage.durationMs` populated (from `stats.duration_ms`)
- `usage.numTurns` populated (from `stats.tool_calls`)
- `usage.costUsd === 0`
- `usage.serviceTier === 'free-oauth'`
- `usage.sessionLevel === true`
- All existing `cnk/test/adapters/gemini.*` tests pass; new translator/usage tests pass; optional live test passes with `CNK_GEMINI_LIVE=1`
- `gemini.ts` LOC ~680 (current 600 + ~80 added per §3 row 11)
- Notify-protocol parity table (§1 motivation table) closes 4/5 rows. The 5th row (input tokens 20299) is documented as known CLI-binary limitation, not a defect.

## 12. Future migration path

When `@google/gemini-cli-sdk` publishes to npm and exposes `instructions:`, `tools:`, custom system prompt override, and the implementation-status doc marks subagents/skills as supported:

1. Add the SDK as exact-pinned dep alongside subprocess fallback.
2. Implement a parallel `GeminiSdkAgentAdapter` exposing the same `AgentAdapter` interface.
3. Add `--gemini-tier=cli|sdk` flag (or env `CNK_GEMINI_TIER`) defaulting to `cli` while the SDK matures.
4. Cut over default to `sdk` once the live test passes for both, and the input-token overhead drops to claude.ts parity (~3-5K).
5. Delete subprocess path.

This is a separate spec; out of scope here.
