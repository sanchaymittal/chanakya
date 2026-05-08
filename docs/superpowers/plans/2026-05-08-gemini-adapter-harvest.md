# cnk gemini adapter — subprocess parser harvest

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harvest documented `gemini --output-format stream-json` event fields the current parser drops (init.session_id+model, result.stats.duration_ms+tool_calls+models{}, last assistant message text) so cnk gemini adapter ships claude.ts-parity telemetry (sessionId, durationMs, numTurns, model, populated done.summary) and synthesizes `costUsd:0`+`serviceTier:'free-oauth'` for the OAuth-from-cache free tier.

**Architecture:** Refactor pure-function `translateGeminiEvent(raw): AgentEvent[]` into a stateful builder `makeGeminiTranslator(): {translate(raw)}` with closure state `{sessionId?, modelFromInit?, lastAssistantText}`. Add `pickPrimaryModel` (largest-input-tokens entry) + `buildSessionUsage` (synth session-level usage from state + result.stats). Add `--allowed-tools` to `buildSpawnArgs`. Wire builder into `GeminiAgentAdapter.start()`. Existing `translateGeminiEvent` export preserved as thin wrapper over a fresh per-call translator for backwards compat with existing tests.

**Tech Stack:** TypeScript, vitest, node:child_process. Single-file edit on `cnk/src/adapters/gemini.ts` (~80 LOC delta from 673 → ~750). Adapter contract from `cnk/src/adapter.ts` AgentEvent/AgentAdapter (unchanged).

**Spec reference:** `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md` (rev 2, subprocess+harvest).

---

## File Structure

| File | Action | Responsibility |
| --- | --- | --- |
| `cnk/src/adapters/gemini.ts` | Modify | Add types, builder, helpers; wire builder into start(); extend buildSpawnArgs |
| `cnk/tests/gemini-translate.test.ts` | Modify | Keep existing pure-fn tests; add state-aware translator tests |
| `cnk/tests/gemini-usage.test.ts` | Create | Unit tests for `pickPrimaryModel` + `buildSessionUsage` |
| `cnk/tests/gemini-adapter.test.ts` | Modify | Add end-to-end test using captured real `result` fixture; add `--allowed-tools` assertion |
| `cnk/tests/live-gemini.test.ts` | Modify | Refresh assertions for new harvested fields (kept opt-in via `CNK_GEMINI_LIVE=1`) |
| `cnk/README.md` | Modify | Doc the 20K input-token CLI-binary overhead as known limitation |

No new files in `cnk/src/`. No restructure of `_internal/` helpers — single-file scope per spec §4.1.

---

## Task 1: Add `--allowed-tools` flag to buildSpawnArgs

**Files:**
- Modify: `cnk/src/adapters/gemini.ts:216-235`
- Modify: `cnk/tests/gemini-adapter.test.ts` (add test alongside existing buildSpawnArgs tests)

**Spec §3 row 9:** allowlist `[read_file, write_file, glob, grep_search, replace, run_shell_command]` via `--allowed-tools`. Defense-in-depth alongside `--yolo`. Tool names verified against gemini-cli-core 0.41.2 source.

- [ ] **Step 1: Write the failing test** in `cnk/tests/gemini-adapter.test.ts` (append to existing `describe('buildSpawnArgs', ...)`)

```ts
import { buildSpawnArgs, GeminiAgentAdapter } from '../src/adapters/gemini.js'

it('includes --allowed-tools allowlist matching cnk worker discipline', () => {
  const { spawnArgs } = buildSpawnArgs({ intent: 'hello', model: undefined })
  // Flag should appear once, followed by 6 tool names in declared order.
  const idx = spawnArgs.indexOf('--allowed-tools')
  expect(idx).toBeGreaterThanOrEqual(0)
  expect(spawnArgs.slice(idx + 1, idx + 7)).toEqual([
    'read_file',
    'write_file',
    'glob',
    'grep_search',
    'replace',
    'run_shell_command',
  ])
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/gemini-adapter.test.ts -t "allowed-tools"`
Expected: FAIL — `idx === -1` because the flag isn't there yet.

- [ ] **Step 3: Implement** by editing `cnk/src/adapters/gemini.ts:221`

Change:

```ts
const spawnArgs = ['--output-format', 'stream-json', '--yolo']
```

to:

```ts
const spawnArgs = [
  '--output-format', 'stream-json',
  '--yolo',
  '--allowed-tools',
  'read_file', 'write_file', 'glob', 'grep_search', 'replace', 'run_shell_command',
]
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/gemini-adapter.test.ts -t "allowed-tools"`
Expected: PASS.

- [ ] **Step 5: Run full adapter test file to confirm no regressions**

Run: `npx vitest run tests/gemini-adapter.test.ts`
Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/adapters/gemini.ts cnk/tests/gemini-adapter.test.ts
git commit -m "feat(cnk): add --allowed-tools allowlist to gemini spawn args"
```

---

## Task 2: Add `pickPrimaryModel` helper

**Files:**
- Modify: `cnk/src/adapters/gemini.ts` (append to bottom-of-file helper section, near `toTokenCount`)
- Create: `cnk/tests/gemini-usage.test.ts`

**Spec §4.4:** primary = entry with largest `input_tokens`; fallback to init-time model name when `models` map empty or absent.

- [ ] **Step 1: Write failing tests** at `cnk/tests/gemini-usage.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { pickPrimaryModel } from '../src/adapters/gemini.js'

describe('pickPrimaryModel', () => {
  it('returns fallback when models map is empty', () => {
    expect(pickPrimaryModel({}, 'auto-gemini-3')).toBe('auto-gemini-3')
  })

  it('returns fallback when models map missing entirely', () => {
    expect(pickPrimaryModel(undefined, 'auto-gemini-3')).toBe('auto-gemini-3')
  })

  it('returns sole model name when only one entry', () => {
    expect(
      pickPrimaryModel({ 'gemini-2.5-flash': { input_tokens: 100 } }, 'auto'),
    ).toBe('gemini-2.5-flash')
  })

  it('picks the entry with the largest input_tokens', () => {
    expect(
      pickPrimaryModel(
        {
          'gemini-2.5-flash-lite': { input_tokens: 761 },
          'gemini-3-flash-preview': { input_tokens: 19538 },
        },
        'auto',
      ),
    ).toBe('gemini-3-flash-preview')
  })

  it('treats missing input_tokens as zero', () => {
    expect(
      pickPrimaryModel(
        {
          'a': {},
          'b': { input_tokens: 5 },
        },
        'fallback',
      ),
    ).toBe('b')
  })

  it('returns undefined when both models map and fallback are absent', () => {
    expect(pickPrimaryModel({}, undefined)).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/gemini-usage.test.ts`
Expected: FAIL — `pickPrimaryModel` not exported.

- [ ] **Step 3: Implement in `cnk/src/adapters/gemini.ts`** (append after `toTokenCount`, before `toError`)

```ts
export function pickPrimaryModel(
  models: Record<string, { input_tokens?: number }> | undefined,
  fallback: string | undefined,
): string | undefined {
  if (!models) return fallback
  const entries = Object.entries(models)
  if (entries.length === 0) return fallback
  let bestName: string | undefined
  let bestTokens = -1
  for (const [name, m] of entries) {
    const t = typeof m?.input_tokens === 'number' ? m.input_tokens : 0
    if (t > bestTokens) {
      bestTokens = t
      bestName = name
    }
  }
  return bestName ?? fallback
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/gemini-usage.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/adapters/gemini.ts cnk/tests/gemini-usage.test.ts
git commit -m "feat(cnk): add pickPrimaryModel helper for gemini result harvest"
```

---

## Task 3: Add `buildSessionUsage` helper

**Files:**
- Modify: `cnk/src/adapters/gemini.ts` (append after `pickPrimaryModel`)
- Modify: `cnk/tests/gemini-usage.test.ts` (append `describe('buildSessionUsage')`)

**Spec §4.4:** synthesize one session-level `usage` AgentEvent from translator state + `result.stats`. Always sets `costUsd: 0` and `serviceTier: 'free-oauth'` and `sessionLevel: true`.

- [ ] **Step 1: Add new types in `cnk/src/adapters/gemini.ts`** at the type-declarations block near top of file

Append (after `interface GeminiResultEvent { ... }`):

```ts
/**
 * Internal translator state. Carried across translate() calls within one
 * session so init metadata + assistant text accumulator are visible to the
 * terminal `result` event handler.
 */
export interface TranslatorState {
  sessionId?: string
  modelFromInit?: string
  lastAssistantText: string
}

export type GeminiResultStats = NonNullable<GeminiResultEvent['stats']>
```

Then update the `GeminiResultEvent` interface to include the harvested fields. Find the existing block and replace with:

```ts
interface GeminiResultEvent {
  type: 'result'
  status: string
  stats?: {
    total_tokens?: number
    input_tokens?: number
    output_tokens?: number
    cached?: number
    input?: number
    duration_ms?: number
    tool_calls?: number
    models?: Record<
      string,
      {
        total_tokens?: number
        input_tokens?: number
        output_tokens?: number
        cached?: number
        input?: number
      }
    >
  }
  timestamp?: string
}
```

- [ ] **Step 2: Write the failing test** — append to `cnk/tests/gemini-usage.test.ts`

```ts
import { buildSessionUsage } from '../src/adapters/gemini.js'

describe('buildSessionUsage', () => {
  const baseState = { sessionId: 'sess-1', modelFromInit: 'auto-gemini-3', lastAssistantText: '' }

  it('synthesizes session-level usage with all harvested fields', () => {
    const evt = buildSessionUsage(baseState, {
      total_tokens: 20884,
      input_tokens: 20299,
      output_tokens: 33,
      cached: 0,
      duration_ms: 5883,
      tool_calls: 0,
      models: {
        'gemini-2.5-flash-lite': { input_tokens: 761 },
        'gemini-3-flash-preview': { input_tokens: 19538 },
      },
    })
    expect(evt).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 20299,
      outputTokens: 33,
      cachedTokens: 0,
      durationMs: 5883,
      numTurns: 0,
      model: 'gemini-3-flash-preview',
      sessionId: 'sess-1',
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
  })

  it('falls back to modelFromInit when stats.models is empty', () => {
    const evt = buildSessionUsage(baseState, {
      input_tokens: 100,
      output_tokens: 5,
      cached: 0,
    })
    expect(evt).toMatchObject({ model: 'auto-gemini-3' })
  })

  it('handles undefined stats — emits zero tokens, undefined extras, still sets cost+tier+sessionLevel', () => {
    const evt = buildSessionUsage(baseState, undefined)
    expect(evt).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      serviceTier: 'free-oauth',
      model: 'auto-gemini-3',
      sessionId: 'sess-1',
    })
    // durationMs / numTurns must be undefined (not 0) when not present in stats.
    expect((evt as { durationMs?: number }).durationMs).toBeUndefined()
    expect((evt as { numTurns?: number }).numTurns).toBeUndefined()
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/gemini-usage.test.ts -t "buildSessionUsage"`
Expected: FAIL — `buildSessionUsage` not exported.

- [ ] **Step 4: Implement in `cnk/src/adapters/gemini.ts`** (append after `pickPrimaryModel`)

```ts
export function buildSessionUsage(
  state: TranslatorState,
  stats: GeminiResultStats | undefined,
): AgentEvent {
  const primaryModel = pickPrimaryModel(stats?.models, state.modelFromInit)
  const usage: Extract<AgentEvent, { type: 'usage' }> = {
    type: 'usage',
    sessionLevel: true,
    inputTokens: toTokenCount(stats?.input_tokens),
    outputTokens: toTokenCount(stats?.output_tokens),
    cachedTokens: toTokenCount(stats?.cached),
    costUsd: 0,
    serviceTier: 'free-oauth',
  }
  if (typeof stats?.duration_ms === 'number' && Number.isFinite(stats.duration_ms)) {
    usage.durationMs = stats.duration_ms
  }
  if (typeof stats?.tool_calls === 'number' && Number.isFinite(stats.tool_calls)) {
    usage.numTurns = stats.tool_calls
  }
  if (primaryModel) usage.model = primaryModel
  if (state.sessionId) usage.sessionId = state.sessionId
  return usage
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/gemini-usage.test.ts`
Expected: PASS, 9 tests (6 from Task 2 + 3 here).

- [ ] **Step 6: Commit**

```bash
git add cnk/src/adapters/gemini.ts cnk/tests/gemini-usage.test.ts
git commit -m "feat(cnk): add buildSessionUsage helper for gemini result harvest"
```

---

## Task 4: Introduce `makeGeminiTranslator` builder + preserve `translateGeminiEvent`

**Files:**
- Modify: `cnk/src/adapters/gemini.ts:435-507` — refactor `translateGeminiEvent` body into a builder; keep public function as a fresh-state-per-call wrapper for backwards compat
- Modify: `cnk/tests/gemini-translate.test.ts` — existing pure-fn tests should still pass; add new builder-state tests

**Spec §4.3:** translator becomes stateful (closure-scoped). State: `{sessionId?, modelFromInit?, lastAssistantText}`. The legacy `translateGeminiEvent(raw)` export stays — it instantiates a one-shot translator and calls translate once. Existing tests (all single-event, stateless) pass through unchanged. New builder lets the adapter accumulate cross-event state.

- [ ] **Step 1: Write failing test** for the builder. Append to `cnk/tests/gemini-translate.test.ts`

```ts
import { makeGeminiTranslator } from '../src/adapters/gemini.js'

describe('makeGeminiTranslator', () => {
  it('returns a translator with translate() and getState()', () => {
    const t = makeGeminiTranslator()
    expect(typeof t.translate).toBe('function')
    expect(typeof t.getState).toBe('function')
    expect(t.getState()).toEqual({ lastAssistantText: '' })
  })

  it('captures init.session_id + init.model into state', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'init',
      session_id: 'sess-abc',
      model: 'auto-gemini-3',
    })
    expect(out).toEqual([])
    expect(t.getState()).toEqual({
      sessionId: 'sess-abc',
      modelFromInit: 'auto-gemini-3',
      lastAssistantText: '',
    })
  })

  it('accumulates lastAssistantText from assistant message events (last write wins)', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'assistant', content: 'partial', delta: true })
    t.translate({ type: 'message', role: 'assistant', content: 'final answer' })
    expect(t.getState().lastAssistantText).toBe('final answer')
  })

  it('does NOT update lastAssistantText for user or system messages', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'message', role: 'user', content: 'prompt' })
    t.translate({ type: 'message', role: 'system', content: 'system note' })
    expect(t.getState().lastAssistantText).toBe('')
  })
})
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/gemini-translate.test.ts -t "makeGeminiTranslator"`
Expected: FAIL — `makeGeminiTranslator` not exported.

- [ ] **Step 3: Implement** in `cnk/src/adapters/gemini.ts`. Replace the existing `export function translateGeminiEvent(raw: unknown): AgentEvent[] { ... }` block (lines 435-507) with the builder + a thin wrapper:

```ts
export interface GeminiTranslator {
  translate(raw: unknown): AgentEvent[]
  getState(): TranslatorState
}

/**
 * Stateful translator factory. Closure state carries `init` metadata + last
 * assistant text across translate() calls so terminal `result` events can
 * synthesize a session-level usage event and a populated done.summary.
 */
export function makeGeminiTranslator(): GeminiTranslator {
  const state: TranslatorState = { lastAssistantText: '' }
  return {
    getState: () => state,
    translate(raw: unknown): AgentEvent[] {
      if (!isRecord(raw) || typeof raw.type !== 'string') return []

      switch (raw.type) {
        case 'init': {
          if (typeof raw.session_id === 'string') state.sessionId = raw.session_id
          if (typeof raw.model === 'string') state.modelFromInit = raw.model
          return []
        }

        case 'message': {
          const text = typeof raw.content === 'string' ? raw.content : ''
          if (!text) return []
          if (raw.role === 'user') return []
          if (raw.role === 'assistant') {
            state.lastAssistantText = text
            return [{ type: 'message', text }]
          }
          return [{ type: 'thought', text }]
        }

        case 'tool_use': {
          const name = typeof raw.tool_name === 'string' ? raw.tool_name : ''
          const callId = typeof raw.tool_id === 'string' ? raw.tool_id : ''
          if (!name || !callId) return []
          return [
            {
              type: 'tool_call',
              name,
              args: isRecord(raw.parameters) ? raw.parameters : {},
              callId,
            },
          ]
        }

        case 'tool_result': {
          const callId = typeof raw.tool_id === 'string' ? raw.tool_id : ''
          if (!callId) return []
          const status = typeof raw.status === 'string' ? raw.status : ''
          const errBlock = isRecord(raw.error) ? raw.error : null
          const result: Record<string, unknown> = { status, output: raw.output }
          if (errBlock) result.error = errBlock
          return [{ type: 'tool_result', callId, result }]
        }

        case 'result': {
          const stats = isRecord(raw.stats) ? (raw.stats as GeminiResultStats) : undefined
          const status = typeof raw.status === 'string' ? raw.status.toLowerCase() : ''
          const usage = buildSessionUsage(state, stats)
          if (!status) {
            return [usage]
          }
          if (status === 'success' || status === 'ok' || status === 'completed') {
            return [usage, { type: 'done', summary: state.lastAssistantText }]
          }
          return [usage, buildErrorEvent(`gemini result status=${status}`)]
        }

        default:
          return []
      }
    },
  }
}

/**
 * Backwards-compat wrapper for callers that don't carry translator state.
 * Each call gets a fresh translator — state is discarded after the single
 * translate. Use `makeGeminiTranslator()` directly when accumulating state
 * across an event stream.
 */
export function translateGeminiEvent(raw: unknown): AgentEvent[] {
  return makeGeminiTranslator().translate(raw)
}
```

- [ ] **Step 4: Run new tests + existing translate tests** to verify both pass

Run: `npx vitest run tests/gemini-translate.test.ts`
Expected: all PASS — existing pure-fn tests + new builder tests.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/adapters/gemini.ts cnk/tests/gemini-translate.test.ts
git commit -m "refactor(cnk): factor gemini translator into stateful builder"
```

---

## Task 5: Verify result event emits populated done.summary + session-level usage

**Files:**
- Modify: `cnk/tests/gemini-translate.test.ts` (add `describe('makeGeminiTranslator > result event')`)

This is a **verification task** — Task 4 already wired the result handler through `buildSessionUsage` + `state.lastAssistantText`. We just lock the contract with explicit tests.

- [ ] **Step 1: Write failing tests** (appended)

```ts
describe('makeGeminiTranslator > result event integration', () => {
  it('emits session-level usage + done with populated summary on success', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'init', session_id: 'sess-1', model: 'auto-gemini-3' })
    t.translate({ type: 'message', role: 'assistant', content: 'pong-from-cap' })
    const out = t.translate({
      type: 'result',
      status: 'success',
      stats: {
        total_tokens: 20884,
        input_tokens: 20299,
        output_tokens: 33,
        cached: 0,
        duration_ms: 5883,
        tool_calls: 0,
        models: {
          'gemini-2.5-flash-lite': { input_tokens: 761 },
          'gemini-3-flash-preview': { input_tokens: 19538 },
        },
      },
    })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      type: 'usage',
      sessionLevel: true,
      inputTokens: 20299,
      outputTokens: 33,
      durationMs: 5883,
      numTurns: 0,
      model: 'gemini-3-flash-preview',
      sessionId: 'sess-1',
      costUsd: 0,
      serviceTier: 'free-oauth',
    })
    expect(out[1]).toEqual({ type: 'done', summary: 'pong-from-cap' })
  })

  it('emits usage + error when status non-success', () => {
    const t = makeGeminiTranslator()
    t.translate({ type: 'init', session_id: 's', model: 'auto' })
    t.translate({ type: 'message', role: 'assistant', content: 'partial' })
    const out = t.translate({
      type: 'result',
      status: 'failure',
      stats: { input_tokens: 10, output_tokens: 1, cached: 0 },
    })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ type: 'usage', sessionLevel: true })
    expect(out[1]).toMatchObject({ type: 'error', message: 'gemini result status=failure' })
  })

  it('emits usage only when status missing (legacy compat)', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'result',
      status: '',
      stats: { input_tokens: 5, output_tokens: 1, cached: 0 },
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ type: 'usage', sessionLevel: true })
  })

  it('done.summary is empty string when no assistant message arrived before result', () => {
    const t = makeGeminiTranslator()
    const out = t.translate({
      type: 'result',
      status: 'success',
      stats: { input_tokens: 1, output_tokens: 0, cached: 0 },
    })
    const done = out.find((e) => e.type === 'done')
    expect(done).toEqual({ type: 'done', summary: '' })
  })
})
```

- [ ] **Step 2: Run tests**

Run: `npx vitest run tests/gemini-translate.test.ts -t "result event integration"`
Expected: all PASS — these are integration coverage of Task 4's wiring.

- [ ] **Step 3: Commit**

```bash
git add cnk/tests/gemini-translate.test.ts
git commit -m "test(cnk): lock gemini translator result-event contract"
```

---

## Task 6: Wire builder into `GeminiAgentAdapter.start()`

**Files:**
- Modify: `cnk/src/adapters/gemini.ts:251` (the `start()` method) — replace per-event call to `translateGeminiEvent(raw)` with `translator.translate(raw)` against an outer-scoped translator

**Spec §4.5:** instantiate translator once per adapter run; closure state lives for the duration of the stream.

- [ ] **Step 1: Find the call site** by reading `cnk/src/adapters/gemini.ts:300-380` to locate the `parser.feed(...)`-driven event handler.

```bash
grep -n "translateGeminiEvent\|GeminiStreamJsonParser" cnk/src/adapters/gemini.ts
```

The handler invokes `translateGeminiEvent(raw)` for each parsed line. We will introduce `const translator = makeGeminiTranslator()` near the top of `start()` (after `yield { type: 'agent_init_started' }`) and replace the call.

- [ ] **Step 2: Write failing adapter-level test** at `cnk/tests/gemini-adapter.test.ts` (append to existing file)

```ts
import { GeminiAgentAdapter } from '../src/adapters/gemini.js'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

it('end-to-end harvest: yields populated session-level usage + done.summary', async () => {
  const adapter = new GeminiAgentAdapter()

  // ── fake child that streams the captured 0.38.1 result event sequence ──
  const emitter = new EventEmitter()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(emitter, {
    stdout,
    stderr,
    stdin: { write() {}, end() {} },
    pid: 12345,
    killed: false,
    kill() { this.killed = true; emitter.emit('close', 0, null); return true },
  })
  adapter._spawn = (() => child) as never

  const events: import('../src/adapter.js').AgentEvent[] = []
  const iter = adapter.start({ intent: 'hello', cwd: process.cwd() })
  // Feed the captured fixture asynchronously.
  setImmediate(() => {
    emitter.emit('spawn')
    stdout.write(`{"type":"init","timestamp":"2026-05-08T12:38:23.593Z","session_id":"ce4bea20-36f6-4788-9e5d-1dbe1f8446a1","model":"auto-gemini-3"}\n`)
    stdout.write(`{"type":"message","timestamp":"2026-05-08T12:38:23.594Z","role":"user","content":"hello"}\n`)
    stdout.write(`{"type":"message","timestamp":"2026-05-08T12:38:29.371Z","role":"assistant","content":"pong-from-cap","delta":true}\n`)
    stdout.write(`{"type":"result","timestamp":"2026-05-08T12:38:29.476Z","status":"success","stats":{"total_tokens":20884,"input_tokens":20299,"output_tokens":33,"cached":0,"input":20299,"duration_ms":5883,"tool_calls":0,"models":{"gemini-2.5-flash-lite":{"total_tokens":857,"input_tokens":761,"output_tokens":28,"cached":0,"input":761},"gemini-3-flash-preview":{"total_tokens":20027,"input_tokens":19538,"output_tokens":5,"cached":0,"input":19538}}}}\n`)
    stdout.end()
  })

  for await (const evt of iter) {
    events.push(evt)
  }

  const usage = events.find(
    (e): e is Extract<import('../src/adapter.js').AgentEvent, { type: 'usage' }> =>
      e.type === 'usage' && e.sessionLevel === true,
  )
  expect(usage).toBeDefined()
  expect(usage).toMatchObject({
    sessionLevel: true,
    sessionId: 'ce4bea20-36f6-4788-9e5d-1dbe1f8446a1',
    model: 'gemini-3-flash-preview',
    inputTokens: 20299,
    outputTokens: 33,
    durationMs: 5883,
    numTurns: 0,
    costUsd: 0,
    serviceTier: 'free-oauth',
  })

  const done = events.find((e) => e.type === 'done') as Extract<
    import('../src/adapter.js').AgentEvent,
    { type: 'done' }
  >
  expect(done).toBeDefined()
  expect(done.summary).toBe('pong-from-cap')
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/gemini-adapter.test.ts -t "end-to-end harvest"`
Expected: FAIL — current adapter still calls stateless `translateGeminiEvent`, so `usage.sessionId`/`durationMs`/`model`/`done.summary` come back unpopulated.

- [ ] **Step 4: Implement** in `cnk/src/adapters/gemini.ts`. Inside `start()` (around line 280, where the parser is constructed), introduce the translator:

Find:

```ts
yield { type: 'agent_init_started' }

const { spawnArgs, stdinData } = buildSpawnArgs(...)
```

Add right above the parser construction (you'll see something like `const parser = new GeminiStreamJsonParser(...)` further down):

```ts
const translator = makeGeminiTranslator()
```

Then change the parser's event-callback (whose body currently calls `translateGeminiEvent(raw)`) to call the translator:

Find the line with `translateGeminiEvent(raw)` in the `start()` method (search yields exactly one inside `start()`'s parser callback) and replace with:

```ts
const evts = translator.translate(raw)
```

(Variable name match — keep whatever existing `evts`/`translated` name is used; just swap the function call.)

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/gemini-adapter.test.ts -t "end-to-end harvest"`
Expected: PASS.

- [ ] **Step 6: Run full adapter test suite to confirm no regression**

Run: `npx vitest run tests/gemini-adapter.test.ts`
Expected: all PASS.

- [ ] **Step 7: Run full cnk test suite**

Run: `npx vitest run`
Expected: 360 + N new tests PASS (one parallel-flake `dispatch-cancel.test.ts:365` is pre-existing, passes alone).

- [ ] **Step 8: Commit**

```bash
git add cnk/src/adapters/gemini.ts cnk/tests/gemini-adapter.test.ts
git commit -m "feat(cnk): wire stateful translator into gemini adapter start()"
```

---

## Task 7: Update live test to assert harvested fields

**Files:**
- Modify: `cnk/tests/live-gemini.test.ts`

**Spec §7:** opt-in via `CNK_GEMINI_LIVE=1`. Live test currently asserts the old shape; refresh assertions to match the new harvest. Catches stream-json shape drift on CLI bumps.

- [ ] **Step 1: Read the live test** to see current assertions

```bash
cat cnk/tests/live-gemini.test.ts
```

Look for assertions that check `usage` event fields. They likely check only `inputTokens`/`outputTokens`/`cachedTokens`. Extend them.

- [ ] **Step 2: Refresh assertions** — find the section that filters out the terminal usage event (`event.type === 'usage'` with `sessionLevel === true` or the event before `done`) and replace its `expect` block with:

```ts
const sessionUsage = events.find(
  (e): e is Extract<AgentEvent, { type: 'usage' }> =>
    e.type === 'usage' && e.sessionLevel === true,
)
expect(sessionUsage).toBeDefined()
expect(sessionUsage!.serviceTier).toBe('free-oauth')
expect(sessionUsage!.costUsd).toBe(0)
expect(typeof sessionUsage!.sessionId).toBe('string')
expect(sessionUsage!.sessionId!.length).toBeGreaterThan(0)
expect(typeof sessionUsage!.model).toBe('string')
expect(sessionUsage!.model!.length).toBeGreaterThan(0)
expect(typeof sessionUsage!.durationMs).toBe('number')
expect(sessionUsage!.inputTokens).toBeGreaterThan(0)

const done = events.find((e) => e.type === 'done') as Extract<AgentEvent, { type: 'done' }>
expect(done).toBeDefined()
// Free-tier 0.38.1 emits a final non-empty assistant message for any successful prompt.
expect(done.summary.length).toBeGreaterThan(0)
```

(If the test imports types from `../src/adapter.js`, reuse that import; add `AgentEvent` to the import list if missing.)

- [ ] **Step 3: Run live test to verify it passes against the real binary**

Run: `CNK_GEMINI_LIVE=1 npx vitest run tests/live-gemini.test.ts`
Expected: PASS (requires `gemini` binary on PATH + valid `~/.gemini/oauth_creds.json`). Skip if not available locally — this test stays opt-in.

- [ ] **Step 4: Run without env var to confirm it skips**

Run: `npx vitest run tests/live-gemini.test.ts`
Expected: SKIP / 0 tests run (or marked as skip per existing convention).

- [ ] **Step 5: Commit**

```bash
git add cnk/tests/live-gemini.test.ts
git commit -m "test(cnk): live gemini test asserts harvested usage + summary"
```

---

## Task 8: Doc the input-token CLI overhead as known limitation

**Files:**
- Modify: `cnk/README.md` — add or extend a "Known Limitations" or "Adapter Notes" section near the gemini adapter mention

**Spec §9 risk row:** the 20K input-token sysprompt overhead lives in the gemini CLI binary (default sysprompt + `~/.gemini/gemini.md` autoload). Adapter cannot remove it without leaving the documented public surface. Future fix when `@google/gemini-cli-sdk` ships and exposes `instructions:` override.

- [ ] **Step 1: Read existing README to find the right anchor**

```bash
grep -n "gemini\|GEMINI\|known\|limitation" cnk/README.md | head
```

- [ ] **Step 2: Add the note** — append (or insert near the gemini adapter section, depending on README structure) the following block:

```markdown
### Gemini adapter — known limitation

The gemini adapter wraps the `gemini` CLI binary (`--output-format stream-json`),
which is Google's documented programmatic interface. The CLI applies a default
system prompt and autoloads `~/.gemini/gemini.md` on every run, costing ~20K
input tokens before the user prompt. The adapter cannot suppress this overhead
without leaving the documented public surface.

User workaround: write an empty `~/.gemini/gemini.md` to drop ~4-5K of the
overhead. The CLI default sysprompt remains.

Structural fix: pending publication of `@google/gemini-cli-sdk` (currently
source-only at github.com/google-gemini/gemini-cli `packages/sdk/`), which
exposes a custom `instructions:` field that replaces the default sysprompt.
See `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md`
§12 for the future migration path.
```

- [ ] **Step 3: Commit**

```bash
git add cnk/README.md
git commit -m "docs(cnk): note gemini CLI input-token overhead as known limitation"
```

---

## Task 9: Run full suite + smoke-check the notify protocol

**Files:** none modified — verification only.

**Spec §11 success criteria:** the notify-protocol smoke run with gemini agent must produce populated `data.summary`, `usage.{model,sessionId,durationMs,numTurns,costUsd,serviceTier,sessionLevel}`.

- [ ] **Step 1: Run full cnk test suite**

```bash
cd cnk
npx vitest run
```

Expected: all previously-passing tests still pass; new harvest tests pass; the one pre-existing parallel-flake (`dispatch-cancel.test.ts:365`) may fail in the parallel run — confirm it passes in isolation:

```bash
npx vitest run tests/unit/dispatch-cancel.test.ts
```

If it fails in parallel only, ignore — pre-existing.

- [ ] **Step 2: Identify the notify-protocol smoke test**

```bash
grep -rln "notify\|kind.*file\|kind.*exec" cnk/tests/ | head
```

Look for a test that dispatches a real-or-mock gemini agent through the cnk notify protocol and asserts on the CE envelope shape.

- [ ] **Step 3: If a mocked smoke test exists**, run it:

```bash
npx vitest run <path-to-smoke-test>
```

Confirm assertions on `data.summary` non-empty + populated usage fields pass with the new harvest. If the smoke test still asserts the old empty-summary shape, update its expectations to match the new contract.

- [ ] **Step 4: Optional live smoke** — if a real-binary notify-smoke runner exists (`cnk/scripts/` or similar), gate it on a local manual run with `CNK_GEMINI_LIVE=1` and `~/.gemini/oauth_creds.json` valid. Capture the resulting JSONL and confirm the terminal CE envelope shows `data.summary` non-empty + `usage.serviceTier === 'free-oauth'`.

- [ ] **Step 5: If smoke-test expectations needed updating**, commit:

```bash
git add cnk/tests/<path>
git commit -m "test(cnk): notify smoke asserts gemini harvested usage + summary"
```

---

## Task 10: Push branch + open PR

**Files:** none modified — workflow only.

- [ ] **Step 1: Confirm branch + commits**

```bash
git log --oneline main..HEAD
```

Expected: 8-9 commits (Task 1-9), all on branch `worktree-feat+cnk-gemini-harvest`.

- [ ] **Step 2: Push the branch**

```bash
git push -u origin worktree-feat+cnk-gemini-harvest
```

- [ ] **Step 3: Open PR**

```bash
gh pr create --title "feat(cnk): gemini adapter — harvest documented stream-json fields" --body "$(cat <<'EOF'
## Summary

Subprocess parser harvest for the cnk gemini adapter. Closes 4/5 telemetry
parity gaps with claude.ts by reading documented `gemini --output-format
stream-json` fields the existing parser dropped.

**Harvest:**
- `init.session_id` → `usage.sessionId`
- `init.model` → fallback for `usage.model`
- `result.stats.duration_ms` → `usage.durationMs`
- `result.stats.tool_calls` → `usage.numTurns`
- `result.stats.models{}` per-model breakdown → primary `usage.model`
- last assistant `message.content` → `done.summary` (replaces the empty string)

**Synthesize:**
- `usage.costUsd: 0` (free-tier OAuth = literal $0 until quota)
- `usage.serviceTier: 'free-oauth'`
- `usage.sessionLevel: true` on terminal usage event

**Defense-in-depth:**
- `--allowed-tools read_file write_file glob grep_search replace run_shell_command` added to spawn args alongside existing `--yolo`.

**Known limitation:** 20K input-token CLI sysprompt overhead remains. Documented
in cnk/README.md as adapter-uncloseable; structural fix deferred to future
`@google/gemini-cli-sdk` migration (out of scope; see spec §12).

**Spec:** `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md` rev 2.

## Test plan
- [x] `cnk/tests/gemini-translate.test.ts` builder + state contract
- [x] `cnk/tests/gemini-usage.test.ts` pickPrimaryModel + buildSessionUsage
- [x] `cnk/tests/gemini-adapter.test.ts` end-to-end fixture + --allowed-tools
- [x] `cnk/tests/live-gemini.test.ts` asserts harvested usage shape (opt-in CNK_GEMINI_LIVE=1)
- [x] notify-protocol smoke updated for populated summary + usage
EOF
)"
```

- [ ] **Step 4: Confirm CI passes** on the PR. If it fails, address per the existing workflow.

---

## Self-Review

Spec coverage:
- §3 #1 transport (subprocess) — unchanged, no task needed
- §3 #2 init harvest — Task 4
- §3 #3 result harvest — Tasks 2, 3, 4
- §3 #4 summary source — Task 4 (assistant accumulator), Task 5 (verification)
- §3 #5 cost field — Task 3 (in `buildSessionUsage`)
- §3 #6 session-level usage — Task 3 + Task 6 (wiring)
- §3 #7 backwards compat — preserved via `translateGeminiEvent` wrapper in Task 4
- §3 #8 known limitation — Task 8
- §3 #9 tools allowlist — Task 1
- §3 #10 thinking control — non-goal, no task
- §3 #11 LOC target — emerges from Tasks 1-6
- §6 error handling additions — Task 5 (`status` non-success path tested)
- §7 testing — Tasks 1-7
- §11 success criteria — Task 9 verification
- §12 future migration path — covered by spec, no plan task needed

Placeholder scan:
- All tasks have explicit code blocks for new code.
- Task 6 step 4 says "search for the line with `translateGeminiEvent(raw)`" rather than giving exact line number — acceptable: the code is small, single match, search-and-replace is precise; line numbers shift after Task 4's refactor so a number would be stale.
- Task 7 step 2 says "find the section that filters out the terminal usage event" — the live test is the engineer's reference; we don't have its full content here but the assertion block is given verbatim. Acceptable: the live test is small (~96 LOC), reading once is cheap.
- Task 9 step 4 says "if a real-binary notify-smoke runner exists" — conditional task with explicit branch. Not a placeholder; the existence of the smoke runner is unknown until the engineer looks.

Type consistency:
- `TranslatorState` field names (`sessionId`, `modelFromInit`, `lastAssistantText`) used consistently in Tasks 3, 4, 5.
- `buildSessionUsage` signature matches between Task 3 (declaration) and Task 4 (consumer in `result` case).
- `pickPrimaryModel` signature: `(models: Record<string, {input_tokens?: number}> | undefined, fallback: string | undefined): string | undefined` — used identically in `buildSessionUsage` (Task 3).
- Adapter event types come from `cnk/src/adapter.ts` AgentEvent — unchanged, all new fields (`sessionId`, `costUsd`, `durationMs`, `numTurns`, `serviceTier`, `sessionLevel`) already exist on the `usage` variant (verified at `cnk/src/adapter.ts:30-50`).

Gap check:
- No spec §10 open-question task — those are "resolve at impl time" items per spec. They surface naturally during Tasks 1, 6, 7 (e.g., yargs `--allowed-tools` array-passing convention is verified by Task 1's spawn-args test; tool_calls semantics by live test in Task 7).

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-08-gemini-adapter-harvest.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
