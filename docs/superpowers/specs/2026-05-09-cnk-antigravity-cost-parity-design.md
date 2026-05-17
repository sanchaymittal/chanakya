# cnk Antigravity Adapter — Cost Dashboard Parity

**Status:** Draft (awaiting user review)
**Author:** Claude (Opus 4.7) on `docs/cnk-antigravity-cost-parity`
**Date:** 2026-05-09
**Scope:** `packages/daemon/src/adapters/antigravity.ts` + 1 new file
**Estimated delta:** ~120 LOC (1 new file ~70 LOC, adapter delta ~50 LOC) + tests

---

## 1. Context

### 1.1 What antigravity-cli actually is

User asked whether antigravity uses Gemini under the hood. Discovery says **no**: it is a wrapper around Codeium/Windsurf's Antigravity sidecar (`language_server` binary), spoken to over local H2/ConnectRPC. The CLI calls the `exa.language_server_pb.LanguageServerService/GetModelResponse` RPC — a proprietary protocol — and the sidecar proxies Claude / Gemini / GPT-OSS through the user's IDE-tied Antigravity subscription. Models exposed:

```
antigravity-gemini-3-flash, antigravity-gemini-3.1-pro-{high,low},
antigravity-claude-sonnet-4-6, antigravity-claude-opus-4-6-thinking,
antigravity-gpt-oss-120b
```

`@sanchaymittal/antigravity-cli@0.1.1` ships its own agent loop (`src/agent.js`, 50-turn cap, OpenAI-style messages, `<tool_call>` XML, terminates via `task_complete`). The cnk adapter today drives that loop in-process.

### 1.2 Where the cnk adapter stands

`packages/daemon/src/adapters/antigravity.ts` emits `message + done + error` only. It documents (lines 8–13):

> AG's runAgent does not surface tool_call/tool_result events through its public logger interface. Usage events are unavailable because AG has no streaming token-count callback — snapshotUsage/diffUsage require a completed run and produce no yield-able event after drain.

That comment is correct in spirit but the underlying reason is stronger than stated — see §2.

### 1.3 Precedent — Gemini PR #394 (2026-05-09)

The gemini adapter just shipped cost parity with claude.ts using the canonical event shape from `packages/daemon/src/adapter.ts:30-55`:

- `inputTokens` = uncached delta (matches claude.ts SDK semantics)
- `cacheCreationInputTokens`, `ephemeral5mInputTokens`, `ephemeral1hInputTokens` = 0 unconditionally (gemini has no cache)
- `reasoningOutputTokens` harvested synchronously from `~/.gemini/tmp/<projectTempDir>/chats/session-*-<sessionId>.json`
- `serviceTier` = `'free-oauth'`

This spec mirrors that shape for antigravity, with field zeroing and a different harvest strategy because the data isn't there to harvest.

---

## 2. Constraints discovered via spike

### 2.1 AG sidecar exposes ZERO usage telemetry

Smoke at `/tmp/ag-spike/dump.cjs` (intercepts `makeH2JsonCall` for `GetModelResponse`):

```
[GMR-keys] [ 'response' ]
[GMR-full] {"response":"PONG"}
[final-_session] {"timestamp":..., "inputTokens":0, "outputTokens":0, "model":null}
```

`GetModelResponse` returns **only** `{response: <string>}`. The `recordUsage()` call at `node_modules/@sanchaymittal/antigravity-cli/src/sidecar/raw.js:267` checks `result.usage || result.tokens || result.usageMetadata` — none of those keys are present. The call is dead code (a placeholder the upstream author left for if/when the sidecar starts populating them).

Consequences:
- `_session` (the module-level singleton in `usage.js`) never increments.
- `~/.ag-usage.json` stays empty when driven programmatically (`cli.js` only writes via `persistRunUsage(delta)`, and `diffUsage` returns `null` for zero deltas).
- Snapshot/diff approach (the obvious move) is dead-on-arrival.

This invalidates the cheap "Approach A" path. We must **compute counts ourselves**.

### 2.2 The patchable seam

Smoke at `/tmp/ag-spike/patch.cjs` confirms: `agent.js` does

```js
const _raw = require('./sidecar/raw');
// ...
result = await _raw.callRawInference(ctx, messages, modelEnum, currentToolDefs);
```

`agent.js` holds a reference to the **exports object**, not a destructured local. Mutating `rawMod.callRawInference` after load is observed at the call site. Verified empirically — 2 turns observed, char accumulation correct (inputChars=2445, outputChars=8 for a 1-word PONG run).

### 2.3 ESM `await import()` returns frozen Module

Smoke at `/tmp/ag-spike/esm.mjs`:

```
TypeError: Cannot assign to read only property 'callRawInference' of object '[object Module]'
```

Current adapter uses `await import('@sanchaymittal/antigravity-cli/src/agent')` — frozen Namespace, no patching possible.

Smoke at `/tmp/ag-spike/createrequire.mjs` confirms: `createRequire(import.meta.url)` gives back the **mutable CJS exports** Node holds in `Module._cache`. Patching works. `[hits-via-createRequire] 2`.

So the design requires switching the adapter's loader from `await import` → `createRequire`.

---

## 3. Goal (user-confirmed)

> Cost dashboard parity. Match claude/gemini so usage events flow into the same telemetry pipeline. Session-level numbers enough — no per-turn detail required.

**Out of scope** (deferred follow-ups): per-turn observability, tool_call/tool_result events, owning the agent loop. See §10.

---

## 4. Approach P — Property-patch + per-ctx accumulator

### 4.1 Rejected alternatives

| Approach | Why rejected |
|---|---|
| **A. Snapshot/diff `_session`** | Dead — sidecar emits no usage fields; `_session` never increments (§2.1). Was the intuitive path; smoke disproved it. |
| **B. Patch `printToolCall` from `ui.js` for tool events** | Different goal (per-turn observability, not cost). Future PR. |
| **C. Bypass `runAgent`, drive own loop on `_raw.callRawInference`** | ~200 LOC, re-implements task_complete + tool dispatch + spinner replacement. Strictly more powerful than P, but P costs ~50 LOC and serves the chosen goal. C remains available as a follow-up if observability becomes required. |
| **AsyncLocalStorage hijack of `recordUsage`** | `raw.js:2` does `const { recordUsage } = require('./usage')` — destructured at module load. ALS-replacing `module.exports.recordUsage` does nothing (raw.js's local binding still points at the original). Load-order disciplinable but fragile. |
| **Mutex serialize concurrent dispatches + snapshot/diff** | Pointless if `_session` never populates (it doesn't). |
| **Char-from-intent-only estimation** | Misses system prompt + tool defs + observations (5–10× of total tokens). Useless for cost ranking. |

### 4.2 Mechanism

A new module `packages/daemon/src/adapters/antigravity-usage-patch.ts` exports:

```ts
const INSTALLED = Symbol.for('cnk.antigravity.usage-patch')
const accs = new WeakMap<object, Accumulator>()

interface Accumulator {
  inputChars: number
  outputChars: number
  turns: number
}

export function installUsagePatch(rawMod: AnyRawModule): void
export function attachAccumulator(ctx: object): Accumulator
export function readAccumulator(ctx: object): Readonly<Accumulator> | undefined
export function detachAccumulator(ctx: object): void
```

- `installUsagePatch` is **idempotent per process** — guarded by `Symbol.for('cnk.antigravity.usage-patch')` on the raw module. Re-imports of the adapter (or daemon hot-paths) install once and never stack wrappers. Early-return if `typeof rawMod.callRawInference !== 'function'` — see §9 risk 2.
- `attachAccumulator(ctx)` registers a fresh accumulator under the AG ctx object (same object the adapter passes to `runAgent`). The patched `callRawInference` looks up the accumulator via the ctx argument — guaranteed unique per dispatch.
- `readAccumulator(ctx)` returns a frozen snapshot for emission. Must be called before `detachAccumulator(ctx)`.
- `detachAccumulator(ctx)` removes the entry from the WeakMap. Belt-and-suspenders — `WeakMap` GCs entries when ctx is dropped, but explicit detach prevents accidental over-counting if the same ctx is re-used.
- The patched function delegates to the original on every turn; counting is non-blocking, all-synchronous.

### 4.3 Counting rules

Per `_raw.callRawInference(ctx, messages, modelEnum, tools)` invocation:

```ts
// before delegating to original:
acc.turns++
for (const m of messages) acc.inputChars += String(m.content || '').length
if (tools) acc.inputChars += JSON.stringify(tools).length

// after original returns:
if (typeof result.content === 'string') acc.outputChars += result.content.length
if (Array.isArray(result.toolCalls) && result.toolCalls.length) {
  acc.outputChars += JSON.stringify(result.toolCalls).length
}
```

Rationale:
- `messages[].content` already accumulates across turns inside agent.js (system prompt → user intent → assistant content → tool result observations → ...). Our per-turn sum reflects total prompt size at that turn — matches LLM billing semantics for cumulative-prompt models.
- We DO NOT subtract previous-turn input to compute "uncached delta" because AG has no caching; the full prompt is processed every turn. Summing per-turn input chars matches what the model sees end-to-end.
- `result.toolCalls` JSON length is included in output because the model's emitted tokens include tool-call args.
- Tool *results* (observations) flow back as `messages` on the next turn, so they show up in `inputChars` automatically.

### 4.4 Concurrency

- `WeakMap<ctx, Accumulator>` keyed by per-dispatch ctx object → no shared state, no mutex needed.
- The adapter creates a fresh `ctx` object per `start()` call (it already does, see L96-L100 of current adapter).
- Two concurrent dispatches → two ctx objects → two accumulators → independent attribution.

### 4.5 Char-to-token ratios

Per-model-family lookup at emit time:

| Model family prefix | chars/token | Source |
|---|---|---|
| `antigravity-claude-*` | 3.5 | Anthropic published rule of thumb |
| `antigravity-gemini-*` | 4.0 | Google literature average |
| `antigravity-gpt-oss-*` | 4.0 | OpenAI cl100k literature average |

Estimates only. Documented as such via `serviceTier: 'antigravity-estimate'` so dashboards can flag non-authoritative counts. ±20% accuracy is sufficient for cost ranking — the dashboard's job is "is X cheaper than Y", not "how many tokens exactly".

### 4.6 Emission timing

Inside the existing run lifecycle in `antigravity.ts`:

```ts
const runPromise = ag.runAgent(ctx, ...)
  .then(({ done }) => {
    pushUsageEvent(ctx, modelKey, runStartMs)   // ← new
    push({ type: 'done', summary: done ? '' : 'max turns reached' })
  })
  .catch((err) => {
    pushUsageEvent(ctx, modelKey, runStartMs)   // ← new (best-effort even on error)
    push({ type: 'error', kind: 'unknown', message: ..., retryable: false })
  })
  .finally(() => {
    detachAccumulator(ctx)                       // ← new
    terminated = true
    notify?.()
  })
```

`pushUsageEvent` reads the accumulator, applies the ratio, pushes a single `usage` event onto the same queue every other event uses, then returns. No re-entrancy concerns because all events go through the same `push()` function and are drained by the `outer:` loop in order.

This places the usage event immediately before `done` / `error` — matches claude.ts and gemini.ts ordering.

---

## 5. Adapter delta in `antigravity.ts`

### 5.1 Loader switch

Replace the `await import(...)` block in `loadAgModules()` with `createRequire`. **Keep the function `async`** so the existing `_loadAgModules` injection seam (which may return a Promise from a fake) is preserved unchanged:

```ts
import { createRequire } from 'node:module'
import { installUsagePatch } from './antigravity-usage-patch.js'

const requireCjs = createRequire(import.meta.url)

async function loadAgModules(): Promise<{
  resolveModel: typeof ResolveModelFn
  runAgent: typeof RunAgentFn
  initMcpServers: typeof InitMcpServersFn
  shutdownMcpServers: typeof ShutdownMcpServersFn
  discoverSidecar: typeof DiscoverSidecarFn
}> {
  const rawMod = requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/raw.js')
  installUsagePatch(rawMod)  // idempotent per process
  return {
    resolveModel:        requireCjs('@sanchaymittal/antigravity-cli/src/models.js').resolveModel,
    runAgent:            requireCjs('@sanchaymittal/antigravity-cli/src/agent.js').runAgent,
    initMcpServers:      requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').initMcpServers,
    shutdownMcpServers:  requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').shutdownMcpServers,
    discoverSidecar:     requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/discovery.js').discoverSidecar,
  }
}
```

The function body is now synchronous (no `await`), but the `async` keyword keeps the return type a Promise — caller `await` and the `_loadAgModules` injection seam type stay identical. Test fakes that return Promises continue to work.

### 5.2 attach + emit + detach

Inside `start()`, after the `ctx` is constructed (current L96-L100):

```ts
attachAccumulator(ctx)
const runStartMs = Date.now()
```

Add `pushUsageEvent` helper inside `start()`:

```ts
function pushUsageEvent(): void {
  const acc = readAccumulator(ctx)
  if (!acc || acc.turns === 0) return   // no calls happened — init failed before any inference
  const ratio = ratioFor(modelKey)      // 3.5 / 4.0 / 4.0
  push({
    type: 'usage',
    inputTokens:                Math.round(acc.inputChars / ratio),
    outputTokens:               Math.round(acc.outputChars / ratio),
    cachedTokens:               0,
    cacheCreationInputTokens:   0,
    ephemeral5mInputTokens:     0,
    ephemeral1hInputTokens:     0,
    reasoningOutputTokens:      0,
    model:                      modelKey,
    serviceTier:                'antigravity-estimate',
    sessionLevel:               true,
    numTurns:                   acc.turns,
    durationMs:                 Date.now() - runStartMs,
    costUsd:                    0,
  })
}
```

Wire into `.then` / `.catch` (§4.6) and `.finally` calls `detachAccumulator(ctx)`.

### 5.3 Update header doc comment

Replace lines 8-13 of current adapter with:

```ts
/*
 * AG's runAgent does not surface tool_call/tool_result events through its
 * public logger interface (printToolCall writes directly to process.stderr).
 * This adapter emits message + usage + done + error.
 *
 * Usage counts are estimated from char-counts at the _raw.callRawInference
 * boundary because the AG sidecar's GetModelResponse RPC currently returns
 * only {response}, with no usage/tokens/usageMetadata field. See
 * antigravity-usage-patch.ts and the cost-parity spec.
 */
```

---

## 6. Event shape — final

```ts
{
  type: 'usage',
  inputTokens: number,                  // round(inputChars / ratio)
  outputTokens: number,                 // round(outputChars / ratio)
  cachedTokens: 0,
  cacheCreationInputTokens: 0,
  ephemeral5mInputTokens: 0,
  ephemeral1hInputTokens: 0,
  reasoningOutputTokens: 0,
  model: 'antigravity-gemini-3-flash',  // requested model key, verbatim
  serviceTier: 'antigravity-estimate',  // dashboard signal: estimated, not authoritative
  sessionLevel: true,
  numTurns: number,
  durationMs: number,
  costUsd: 0,                           // AG is subscription, no per-token billing
}
```

Field-level rationale:

| Field | Value | Why |
|---|---|---|
| `inputTokens` | ratio-applied | Mirrors claude.ts uncached-delta semantics. AG has no caching, so total = uncached. |
| `outputTokens` | ratio-applied | Mirrors claude.ts. |
| `cachedTokens` | 0 | AG sidecar has no prompt cache; field present for shape parity. |
| `cacheCreationInputTokens` | 0 | Same. |
| `ephemeral5mInputTokens` / `ephemeral1hInputTokens` | 0 | Same — claude-only fields, gemini PR #394 set 0 too. |
| `reasoningOutputTokens` | 0 | AG sidecar exposes no thinking-budget breakdown. |
| `model` | requested model key | E.g. `antigravity-gemini-3-flash`. Same shape as gemini PR #394's `model` field. |
| `serviceTier` | `'antigravity-estimate'` | New value. Dashboards can render non-authoritative counts differently (e.g. greyed-out, ± symbol). |
| `sessionLevel` | `true` | One event per dispatch, matching gemini PR #394 pattern. |
| `numTurns` | accumulator value | Useful diagnostic; claude.ts SDK provides this too. |
| `durationMs` | wall-clock ms | Wall time around the runAgent promise, not API time (AG has no separate API-time field). |
| `costUsd` | 0 | AG is subscription — no per-token cost computable. 0 signals "not billable". Future: if AG ever exposes per-call cost, swap. |

---

## 7. Tests

Vitest, in `packages/daemon/tests/antigravity-adapter.test.ts` (extend existing file).

### 7.1 Existing tests

Must continue passing **unchanged**. The `_loadAgModules` injection seam type signature is preserved (`async` keyword stays — see §5.1). Existing fakes that return Promises continue to work without edits.

### 7.2 New: usage event emitted with correct counts

Inject a fake `_raw.callRawInference` via `_loadAgModules` that returns `{content: 'X'.repeat(40), toolCalls: [{name:'task_complete', arguments:{summary:'done'}}]}` for the second turn (first turn returns content with no toolCalls so the agent loops once).

Assert:
- One `usage` event present in the yielded sequence.
- `usage.inputTokens > 0` and proportional to the synthesized prompt size / ratio.
- `usage.outputTokens > 0`, includes both content chars and tool-call JSON chars.
- `usage.numTurns === 2`.
- `usage.serviceTier === 'antigravity-estimate'`.
- `usage.cacheCreationInputTokens === 0` and friends.
- Event ordered before `done`.

### 7.3 New: usage event emitted on error path

Inject a fake `runAgent` that throws after one turn of fake inference. Assert `usage` event present (even non-zero turns) followed by `error` event. Confirms `.catch` branch wires `pushUsageEvent` correctly.

### 7.4 New: usage event NOT emitted when init fails before any inference

Inject `_loadAgModules` failure or `discoverSidecar` failure. Assert no `usage` event in stream — only `agent_init_failed`. (`turns === 0` short-circuits emission.)

### 7.5 New: concurrent dispatches get independent attribution

Run two `start()` async iterators in parallel with different fake `runAgent` implementations producing different char counts. Assert each iterator's `usage` event reflects its OWN counts only, not the sum. Validates per-ctx WeakMap attribution.

### 7.6 New: idempotent patch installer

Call `installUsagePatch(fakeRawMod)` twice. Assert `fakeRawMod.callRawInference` is wrapped exactly once (introspect via `Symbol.for('cnk.antigravity.usage-patch')`).

### 7.7 New: ratio lookup for unknown model

Pass an unrecognized model key (e.g. `antigravity-future-model`). Assert ratio falls back to a default (4.0) and emission still works without throwing.

---

## 8. Edge cases

| Case | Behavior |
|---|---|
| Zero turns (init failed) | No usage event. Existing `agent_init_failed` event is the terminal. |
| One turn, no tool calls (model answered immediately, no `task_complete`) | Usage event with `numTurns: 1`. AG returns `{done: false}` — adapter emits `done` with `summary: 'max turns reached'` per existing logic. (Edge of agent.js semantics, not our problem.) |
| Cancellation mid-turn | `.catch(cancelled)` branch emits usage with what accumulated, then `error` event. |
| Sidecar drops connection mid-RPC | AG's `_raw.callRawInference` throws → `.catch` branch → usage + error. Same as cancel path. |
| AG package upgraded, `callRawInference` removed | `installUsagePatch` early-returns if `typeof rawMod.callRawInference !== 'function'`; usage events stop emitting (acc stays at 0) but adapter still works. Logged once via `agent_init_started` thought-channel? Not in v1 — silent fall-back is acceptable since ops will notice missing usage. |
| AG sidecar starts populating `result.usage` in a future version | Our patcher still runs and counts chars. Independent. Follow-up PR can prefer real counts when present. |

---

## 9. Risks + mitigations

1. **Char-to-token ratio drift.** Tokenizer changes shift the ratio. Mitigation: documented via `serviceTier: 'antigravity-estimate'`. Dashboards can flag. Hardcoded constants in one file — easy to tune later.

2. **AG package internal rename.** If `raw.js`'s `callRawInference` is renamed/removed, our patch silently no-ops. Mitigation: pin `@sanchaymittal/antigravity-cli@^0.1.1` (already in package.json). Add a smoke test that asserts `typeof rawMod.callRawInference === 'function'` before installing — if false, skip install (no telemetry, but no crash). Leave a TODO for upgrade-time validation.

3. **CommonJS-vs-ESM module identity.** If some other code path imports raw.js via ESM `await import()`, it gets the frozen Module wrapper, but the underlying CJS exports object that we mutated is the same — Node wraps the same object on each path. Verified in spike: `[hits-via-createRequire] 2` despite agent.js being CJS.

4. **Forgetting to `detachAccumulator(ctx)` leaks ctx.** WeakMap GC saves us — when the adapter releases its ctx reference, the accumulator goes with it. The explicit `detachAccumulator` in `.finally` is belt-and-suspenders.

5. **Async-in-sync footgun (per `feedback_async_in_sync_parser_loses_race_2026_05_09`).** All accumulator reads/writes are synchronous (memory ops). `pushUsageEvent` reads, computes, pushes. No fs, no network, no Promise. Race-free.

---

## 10. Out of scope / follow-ups

| Follow-up | When | Notes |
|---|---|---|
| Per-turn `usage` events | When debugging needs require it | Trivial extension of patch — push event from inside the wrapper instead of accumulating. Added cost: more events on the wire. |
| `tool_call` / `tool_result` events | When per-turn observability is the goal | Approach B from brainstorm — patch `printToolCall` from `ui.js` to logger, plus tap `messages.push({role:'tool', ...})` in agent.js. |
| Owning the agent loop (Approach C) | When AG's loop becomes a constraint (custom MAX_TURNS, retries, custom system prompt) | ~200 LOC. We import `_raw.callRawInference` directly and reproduce agent.js logic with full event surface. |
| Real `costUsd` | When AG exposes per-call pricing or publishes a price sheet | Currently 0 because subscription. |
| Real `reasoningOutputTokens` | When sidecar exposes a thinking-budget split | Currently 0. |
| `~/.ag-usage.json` write | If AG ecosystem dashboards depend on it | Out of scope — cnk has its own JSONL via dispatch under `~/.cnk/subagents/<id>.jsonl`. |
| Drop the patch when AG sidecar starts populating real usage | When `result.usage` is non-empty for any model | Detect at runtime, prefer real counts, keep estimation as fallback. |

---

## 11. Acceptance criteria

1. `start()` of an antigravity dispatch emits exactly one `usage` event before its terminal `done` or `error` event, when at least one turn ran.
2. The `usage` event matches the canonical `AgentEvent` shape from `packages/daemon/src/adapter.ts:30-55`, with the field values defined in §6.
3. Two concurrent antigravity dispatches each emit independent `usage` events, with token counts attributed correctly to their own runs.
4. Existing `antigravity-adapter.test.ts` cases pass unmodified (other than the loader-signature update).
5. `npm run build` and `npm run test` in `packages/daemon` are green.
6. Dashboard surfaces antigravity usage with `serviceTier: 'antigravity-estimate'` distinguishable from `claude` and `free-oauth` (gemini).

---

## 12. Implementation handoff

Per `feedback_subagent_driven_inline_threshold_2026_05_08`, this is borderline:
- 1 new file ~70 LOC (parser-like — invariant-rich), 1 file edit ~50 LOC (loader + emission)
- Tests ~150 LOC across 6 cases

Recommended: **subagent-driven** (single dispatch, sonnet-4.6, with the spec attached as the brief). Plan task list to be generated via `superpowers:writing-plans` after spec approval.

Tier-3 e2e checkpoint before merge: drive a real AG dispatch through cnk daemon, verify `usage` event in the JSONL output with non-zero token counts. Smoke from this spec (`/tmp/ag-spike/patch.cjs`) is the basis for that checkpoint.
