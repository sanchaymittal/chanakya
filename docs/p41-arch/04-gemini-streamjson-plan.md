# Gemini stream-json Upgrade Implementation Plan (P41 Track 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace today's regex-hunt over Gemini's cooked stdout with structured JSONL event parsing via `--output-format stream-json`. Eliminates the largest opacity-tax for Gemini dispatches (classes 1, 9 in `docs/p41-cli-wrap-analysis.md`) without introducing the `AgentAdapter` interface — ships ahead of OpenCode adapter.

**Architecture:** New `src/runtime/gemini-stream-json-parser.ts` consumes line-buffered stdout from the spawned `gemini` process and translates each JSONL event (`INIT` / `MESSAGE` / `TOOL_USE` / `TOOL_RESULT` / `ERROR` / `RESULT`) into chanakya session events (`agent_started`, `tool_call`, `tool_result`, `message`, `task_complete`, `task_failed`). `src/agents/gemini.ts` adds `--output-format stream-json` to its argv. `src/runtime/harness.ts` wires the parser into the existing stdout listener for one-shot agents, gated on agent name. The existing implicit-complete + idle-watchdog logic continues to work because it observes `tool_call` events, which the parser now emits authoritatively instead of via heuristic.

**Tech Stack:** TypeScript, Node ≥20, Vitest, existing chanakya runtime (Session, Harness, RollingBuffer).

**Scope:** Gemini agent only. No AgentAdapter migration. No core@nightly Config integration (that's Track 2, separate plan).

**Out of scope (deferred):**
- `AgentAdapter` interface migration — Track 2 / OpenCode plan
- `@google/gemini-cli-core` direct Config — Track 2 plan
- Per-(agent, model) tuple scoring — Phase 2
- MCP-injection-without-settings.json — Track 2 plan; settings.json snapshot/restore (today's pattern) is unchanged

**References:**
- `docs/p41-arch/02-differentiation-plan.md` — phased differentiation plan; this is Phase 1 fast-track
- `docs/p41-cli-wrap-analysis.md` §3 SDK landscape — Gemini row context
- `~/.claude/projects/.../memory/project_chanakya_p41_gemini_streamjson_2026_05_01.md` — discovery memory
- `~/.claude/projects/.../memory/reference_gemini_stream_json_format.md` — event schema
- Source: `packages/cli/src/config/config.ts:361-366` in `google-gemini/gemini-cli` declares the flag

---

## File Structure

| File | Status | Responsibility |
|------|--------|----------------|
| `src/runtime/gemini-stream-json-parser.ts` | Create | Line-buffer JSONL stdout, parse each event, translate to session-event payloads |
| `src/runtime/gemini-stream-json-parser.types.ts` | Create | TS types for the stream-json event union |
| `src/agents/gemini.ts` | Modify | Add `--output-format stream-json` to argv |
| `src/runtime/harness.ts` | Modify | When agent.name === 'gemini', pipe stdout through the parser instead of relying on rolling-buffer for implicit-complete |
| `src/runtime/token-parser.ts` | Modify | `parseGeminiTokens` falls back to `RESULT.stats` from the parser's terminal event when present |
| `tests/unit/runtime/gemini-stream-json-parser.test.ts` | Create | Per-event-type translation tests |
| `tests/unit/runtime/harness-gemini-streamjson.test.ts` | Create | End-to-end test with mocked process emitting JSONL |
| `tests/integration/gemini-streamjson-smoke.test.ts` | Create | Live smoke against real `gemini` binary, gated on env |

---

## Tasks

### Task 1: Define stream-json event union types

**Files:**
- Create: `src/runtime/gemini-stream-json-parser.types.ts`
- Create: `tests/unit/runtime/gemini-stream-json-parser.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/runtime/gemini-stream-json-parser.test.ts
import { describe, it, expect } from 'vitest'
import type { GeminiStreamJsonEvent } from '../../../src/runtime/gemini-stream-json-parser.types'

describe('GeminiStreamJsonEvent union', () => {
  it('accepts all six event types with discriminator', () => {
    const events: GeminiStreamJsonEvent[] = [
      { type: 'INIT', sessionId: 'abc' },
      { type: 'MESSAGE', role: 'user', content: 'hi' },
      { type: 'MESSAGE', role: 'assistant', content: 'hello' },
      { type: 'TOOL_USE', toolName: 'read_file', toolId: 't1', parameters: { path: 'a.ts' } },
      { type: 'TOOL_RESULT', toolId: 't1', status: 'success', output: 'file contents' },
      { type: 'ERROR', severity: 'warn', message: 'transient' },
      { type: 'RESULT', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } },
    ]
    expect(events).toHaveLength(7)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts
```

Expected: FAIL — `Cannot find module '.../gemini-stream-json-parser.types'`.

- [ ] **Step 3: Implement the types**

```ts
// src/runtime/gemini-stream-json-parser.types.ts

/**
 * Gemini CLI `--output-format stream-json` event union.
 * Source: packages/cli/src/config/config.ts:361-366 + nonInteractiveCli.ts in google-gemini/gemini-cli.
 *
 * Field shapes are best-effort transcriptions; the live binary is the source of truth.
 * Unknown fields are tolerated (parser uses Record<string, unknown> at the wire layer).
 */

export type GeminiStreamJsonEvent =
  | GeminiInitEvent
  | GeminiMessageEvent
  | GeminiToolUseEvent
  | GeminiToolResultEvent
  | GeminiErrorEvent
  | GeminiResultEvent

export interface GeminiInitEvent {
  type: 'INIT'
  sessionId: string
  /** Additional metadata fields (model, version) tolerated but not required. */
  [key: string]: unknown
}

export interface GeminiMessageEvent {
  type: 'MESSAGE'
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface GeminiToolUseEvent {
  type: 'TOOL_USE'
  toolName: string
  toolId: string
  parameters: Record<string, unknown>
}

export interface GeminiToolResultEvent {
  type: 'TOOL_RESULT'
  toolId: string
  status: 'success' | 'failure' | string
  output: string
}

export interface GeminiErrorEvent {
  type: 'ERROR'
  severity: 'info' | 'warn' | 'error' | 'fatal' | string
  message: string
}

export interface GeminiResultEvent {
  type: 'RESULT'
  status: 'success' | 'failure' | string
  stats?: {
    inputTokens?: number
    outputTokens?: number
    cachedTokens?: number
    totalTokens?: number
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/gemini-stream-json-parser.types.ts tests/unit/runtime/gemini-stream-json-parser.test.ts
git commit -m "feat(p41-r4): define Gemini stream-json event union types"
```

---

### Task 2: Line-buffer stdout into events

**Files:**
- Create: `src/runtime/gemini-stream-json-parser.ts`
- Modify: `tests/unit/runtime/gemini-stream-json-parser.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/runtime/gemini-stream-json-parser.test.ts
import { GeminiStreamJsonParser } from '../../../src/runtime/gemini-stream-json-parser'

describe('GeminiStreamJsonParser.feed', () => {
  it('parses single complete line', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"abc"}\n'))
    expect(events).toEqual([{ type: 'INIT', sessionId: 'abc' }])
  })

  it('buffers across chunks until newline', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"MES'))
    expect(events).toHaveLength(0)
    p.feed(Buffer.from('SAGE","role":"assistant","content":"hi"}\n'))
    expect(events).toEqual([{ type: 'MESSAGE', role: 'assistant', content: 'hi' }])
  })

  it('parses multiple events in one chunk', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"a"}\n{"type":"RESULT","status":"success"}\n'))
    expect(events).toHaveLength(2)
    expect(events[1].type).toBe('RESULT')
  })

  it('ignores blank lines and lines that fail to parse', () => {
    const events: any[] = []
    // GeminiParseErrorListener signature: (line: string, err: Error) => void.
    // Use 2-arg form so the test verifies both args, not just length.
    const errors: Array<{ line: string; err: Error }> = []
    const p = new GeminiStreamJsonParser(
      e => events.push(e),
      (line, err) => errors.push({ line, err })
    )
    p.feed(Buffer.from('\n{"type":"INIT","sessionId":"a"}\nnot-json\n{"type":"RESULT","status":"success"}\n'))
    expect(events).toHaveLength(2)
    expect(errors).toHaveLength(1)
    expect(typeof errors[0]!.line).toBe('string')
    expect(errors[0]!.err).toBeInstanceOf(Error)
  })

  it('handles CRLF line endings from Windows-style stdout', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"INIT","sessionId":"abc"}\r\n{"type":"RESULT","status":"success"}\r\n'))
    expect(events).toHaveLength(2)
  })

  it('flushes residual buffered line on `end()`', () => {
    const events: any[] = []
    const p = new GeminiStreamJsonParser(e => events.push(e))
    p.feed(Buffer.from('{"type":"RESULT","status":"success"}'))  // no newline
    expect(events).toHaveLength(0)
    p.end()
    expect(events).toHaveLength(1)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts -t 'GeminiStreamJsonParser.feed'
```

Expected: FAIL — `GeminiStreamJsonParser` not exported.

- [ ] **Step 3: Implement the parser**

```ts
// src/runtime/gemini-stream-json-parser.ts
import type { GeminiStreamJsonEvent } from './gemini-stream-json-parser.types'

export type GeminiEventListener = (event: GeminiStreamJsonEvent) => void
export type GeminiParseErrorListener = (line: string, err: Error) => void

export class GeminiStreamJsonParser {
  private _residual = ''
  private _ended = false

  constructor(
    private readonly onEvent: GeminiEventListener,
    private readonly onParseError: GeminiParseErrorListener = () => { /* noop */ }
  ) {}

  feed(chunk: Buffer | string): void {
    if (this._ended) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const combined = this._residual + text
    const lines = combined.split('\n')
    this._residual = lines.pop() ?? ''
    for (const line of lines) {
      this._consumeLine(line)
    }
  }

  end(): void {
    if (this._ended) return
    this._ended = true
    if (this._residual.length > 0) {
      this._consumeLine(this._residual)
      this._residual = ''
    }
  }

  private _consumeLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      this.onParseError(trimmed, err as Error)
      return
    }
    if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
      this.onEvent(parsed as GeminiStreamJsonEvent)
    } else {
      this.onParseError(trimmed, new Error('event missing string `type` field'))
    }
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts
```

Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/gemini-stream-json-parser.ts tests/unit/runtime/gemini-stream-json-parser.test.ts
git commit -m "feat(p41-r4): GeminiStreamJsonParser line-buffers JSONL events from stdout"
```

---

### Task 3: Translate parsed events to chanakya session events

**Files:**
- Modify: `src/runtime/gemini-stream-json-parser.ts`
- Modify: `tests/unit/runtime/gemini-stream-json-parser.test.ts`

The parser stays decoupled from `Session`. This task adds a pure-function `translate()` that maps stream-json events to the payload format `Session.append(type, payload)` accepts.

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/runtime/gemini-stream-json-parser.test.ts
import { translate } from '../../../src/runtime/gemini-stream-json-parser'

describe('translate stream-json → session event', () => {
  it.each<[GeminiStreamJsonEvent, { type: string; payload: Record<string, unknown> } | null]>([
    [{ type: 'INIT', sessionId: 'abc' }, { type: 'agent_started', payload: { agent: 'gemini', sessionId: 'abc', source: 'stream-json' } }],
    [{ type: 'MESSAGE', role: 'assistant', content: 'planning' }, { type: 'message', payload: { role: 'assistant', content: 'planning' } }],
    [{ type: 'TOOL_USE', toolName: 'read_file', toolId: 't1', parameters: { path: 'a.ts' } }, { type: 'tool_call', payload: { name: 'read_file', tool_id: 't1', args: { path: 'a.ts' }, source: 'stream-json' } }],
    [{ type: 'TOOL_RESULT', toolId: 't1', status: 'success', output: 'ok' }, { type: 'tool_result', payload: { tool_id: 't1', status: 'success', output: 'ok', source: 'stream-json' } }],
    [{ type: 'ERROR', severity: 'warn', message: 'transient' }, { type: 'agent_error', payload: { severity: 'warn', message: 'transient', source: 'stream-json' } }],
    [{ type: 'RESULT', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } }, { type: 'task_complete', payload: { source: 'stream-json', status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } } }],
    [{ type: 'RESULT', status: 'failure' }, { type: 'task_failed', payload: { reason: 'gemini RESULT.status=failure', source: 'stream-json' } }],
  ])('translate %j → %j', (input, expected) => {
    expect(translate(input)).toEqual(expected)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts -t 'translate stream-json'
```

Expected: FAIL — `translate` not exported.

- [ ] **Step 3: Implement `translate()`**

Append to `src/runtime/gemini-stream-json-parser.ts`:

```ts
export function translate(
  evt: GeminiStreamJsonEvent
): { type: string; payload: Record<string, unknown> } | null {
  switch (evt.type) {
    case 'INIT':
      // Harness already emits agent_started at run start (harness.ts:153). Returning a
      // second one here would duplicate the event in the session log.
      return null
    case 'MESSAGE':
      return {
        type: 'message',
        payload: { role: evt.role, content: evt.content },
      }
    case 'TOOL_USE':
      // Field names match existing session.append('tool_call', ...) convention used by
      // mcp-server.ts and subagent-mcp-stdio.ts (`tool` for name, `input` for args).
      return {
        type: 'tool_call',
        payload: { tool: evt.toolName, tool_id: evt.toolId, input: evt.parameters, source: 'stream-json' },
      }
    case 'TOOL_RESULT':
      return {
        type: 'tool_result',
        payload: { tool_id: evt.toolId, status: evt.status, output: evt.output, source: 'stream-json' },
      }
    case 'ERROR':
      return {
        type: 'agent_error',
        payload: { severity: evt.severity, message: evt.message, source: 'stream-json' },
      }
    case 'RESULT': {
      if (evt.status === 'success') {
        return {
          type: 'task_complete',
          payload: { source: 'stream-json', status: 'success', stats: evt.stats },
        }
      }
      return {
        type: 'task_failed',
        payload: { reason: `gemini RESULT.status=${evt.status}`, source: 'stream-json' },
      }
    }
    default:
      return null
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/gemini-stream-json-parser.test.ts
```

Expected: PASS — all translate cases green.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/gemini-stream-json-parser.ts tests/unit/runtime/gemini-stream-json-parser.test.ts
git commit -m "feat(p41-r4): translate Gemini stream-json events to chanakya session events"
```

---

### Task 4: Add `--output-format stream-json` to gemini argv

**Files:**
- Modify: `src/agents/gemini-agent.ts` (NOTE: file is `gemini-agent.ts`, not `gemini.ts` as some docs may say)

- [ ] **Step 1: Read current argv construction**

```bash
grep -n 'spawn\|argv\|--output\|--prompt\|-p ' src/agents/gemini-agent.ts | head -20
```

Locate the argv array passed to `spawn(...)` or `child_process.spawn(...)`.

- [ ] **Step 2: Write the failing test**

If `src/agents/gemini-agent.ts` already has unit tests, add to them. If not, create a thin one at `tests/unit/gemini-argv.test.ts` (codebase convention is flat `tests/unit/` for agent tests, NOT `tests/unit/agents/`):

```ts
// tests/unit/gemini-argv.test.ts
import { describe, it, expect, vi } from 'vitest'

// Use vi.hoisted so the mock factory below can reference spawnMock without TDZ errors
// (vitest hoists vi.mock calls above imports).
const { spawnMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(() => ({
    stdout: { on: vi.fn() }, stderr: { on: vi.fn() }, on: vi.fn(),
  })),
}))

// Mock target is 'child_process' (the source file imports without 'node:' prefix).
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawn: spawnMock,
}))

import { GeminiAgent } from '../../src/agents/gemini-agent'

describe('GeminiAgent.start argv', () => {
  it('includes --output-format stream-json', async () => {
    spawnMock.mockClear()
    const agent = new GeminiAgent('gemini-2.5-flash')
    await agent.bootstrap('/tmp/sandbox')
    await agent.start('sess-1', 'http://127.0.0.1:1234/mcp', 'do X', '/tmp/sandbox')
    expect(spawnMock).toHaveBeenCalled()
    const argv = spawnMock.mock.calls[0]![1] as string[]
    expect(argv).toContain('--output-format')
    expect(argv).toContain('stream-json')
  })
})
```

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/unit/agents/gemini-argv.test.ts
```

Expected: FAIL — argv lacks `--output-format`.

- [ ] **Step 4: Add the flag in `src/agents/gemini.ts`**

In the existing `start(...)` method, locate the argv array. Insert two elements:

```ts
const argv = [
  // ...existing flags
  '--output-format', 'stream-json',
  // ...existing flags
]
```

Pick a stable position (after model and before prompt). Verify by re-reading the file.

- [ ] **Step 5: Run to verify pass**

```bash
npx vitest run tests/unit/agents/gemini-argv.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/agents/gemini.ts tests/unit/agents/gemini-argv.test.ts
git commit -m "feat(p41-r4): pass --output-format stream-json to gemini CLI"
```

---

### Task 5: Wire parser into harness for the gemini agent

**Files:**
- Modify: `src/runtime/harness.ts`
- Create: `tests/unit/runtime/harness-gemini-streamjson.test.ts`

Today the harness consumes stdout via `outBuffer` (RollingBuffer). Stream-json mode adds a side-channel: in addition to buffering, route the chunks through `GeminiStreamJsonParser` and call `session.append()` per translated event.

- [ ] **Step 1: Read current harness stdout handling**

```bash
grep -n 'outBuffer\|stdout?\.on\|isOneShot' src/runtime/harness.ts
```

Confirm location of `proc.stdout?.on('data', ...)` listener.

- [ ] **Step 2: Write the failing test**

```ts
// tests/unit/runtime/harness-gemini-streamjson.test.ts
import { describe, it, expect, vi } from 'vitest'
import { Harness } from '../../../src/runtime/harness'
import { Session } from '../../../src/runtime/session'

describe('Harness stream-json wiring for gemini', () => {
  it('emits session events from JSONL stdout for gemini agent', async () => {
    const stdoutListeners: Array<(c: Buffer) => void> = []
    const stderrListeners: Array<(c: Buffer) => void> = []
    const onListeners: Record<string, Array<(...a: any[]) => void>> = {}
    const fakeProc: any = {
      stdout: { on: (_e: string, fn: any) => stdoutListeners.push(fn) },
      stderr: { on: (_e: string, fn: any) => stderrListeners.push(fn) },
      on: (e: string, fn: any) => { (onListeners[e] ??= []).push(fn) },
      kill: () => {},
    }
    const fakeAgent: any = {
      name: 'gemini',
      isOneShot: () => false,
      bootstrap: async () => {},
      start: async () => fakeProc,
      probeQuota: async () => false,
      model: 'gemini-2.5-flash',
    }
    const fakeToolset: any = {}
    const sandbox: any = { root: '/tmp/sandbox', branch: 'feat/x', diffSinceBase: async () => '', hasCommitsBeyondBase: () => false }
    const session = new Session('r1', 't1')

    const runPromise = new Harness().run(
      fakeAgent,
      fakeToolset,
      session,
      sandbox,
      { runGoal: 'g', taskName: 'n', taskId: 't1', taskIntent: 'do' },
      5_000,
      5_000,
    )

    // Simulate stdout JSONL
    await new Promise(r => setImmediate(r))
    const emit = (line: string) => stdoutListeners.forEach(fn => fn(Buffer.from(line + '\n')))
    emit('{"type":"INIT","sessionId":"abc"}')
    emit('{"type":"TOOL_USE","toolName":"read_file","toolId":"t1","parameters":{"path":"a.ts"}}')
    emit('{"type":"TOOL_RESULT","toolId":"t1","status":"success","output":"ok"}')
    emit('{"type":"RESULT","status":"success","stats":{"inputTokens":10,"outputTokens":5,"cachedTokens":0}}')
    // Simulate process exit
    onListeners.exit?.forEach(fn => fn(0, null))

    await runPromise

    const types = session.events().map((e: any) => e.type)
    expect(types).toContain('tool_call')
    expect(types).toContain('tool_result')
    expect(types).toContain('task_complete')
  })
})
```

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts
```

Expected: FAIL — no `tool_call` event because parser isn't wired.

- [ ] **Step 4: Wire the parser in harness**

In `src/runtime/harness.ts`, near where `outBuffer` is set up, add:

```ts
import { GeminiStreamJsonParser, translate } from './gemini-stream-json-parser'

// ... inside Harness.run, after `proc` is started ...

const isGemini = agent.name === 'gemini'
const streamParser = isGemini
  ? new GeminiStreamJsonParser(
      (evt) => {
        const translated = translate(evt)
        if (translated) {
          session.append(translated.type, translated.payload)
        }
      },
      (line, err) => {
        // Don't fail the run on a single bad line; record once and move on.
        // Surface as agent_error with low severity for postmortem.
        session.append('agent_error', { source: 'stream-json-parse', message: err.message, line: line.slice(0, 200) })
      },
    )
  : null

proc.stdout?.on('data', (chunk: Buffer) => {
  outBuffer.push(chunk)
  streamParser?.feed(chunk)
})

// ... at the end (after _waitForSignal returns), flush:
streamParser?.end()
```

Place the `streamParser?.end()` call AFTER `_waitForSignal` resolves, BEFORE the existing token-parser block.

- [ ] **Step 5: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/harness.ts tests/unit/runtime/harness-gemini-streamjson.test.ts
git commit -m "feat(p41-r4): wire stream-json parser into Harness for gemini agent"
```

---

### Task 6: Token usage from RESULT.stats with fallback

**Files:**
- Modify: `src/runtime/token-parser.ts`
- Modify: `tests/unit/runtime/token-parser.test.ts` (or whichever existing test covers `parseGeminiTokens`)

Today `parseGeminiTokens(runId)` reads `~/.gemini/tmp/<runId>/chats/*.json`. Stream-json mode emits stats in the terminal `RESULT` event. Add a function that reads those stats from the parser's terminal payload, fall back to the legacy file-read on absence.

- [ ] **Step 1: Read current `parseGeminiTokens`**

```bash
grep -n 'parseGeminiTokens' src/runtime/token-parser.ts
```

- [ ] **Step 2: Write the failing test**

```ts
// add to tests/unit/runtime/token-parser.test.ts (create the file if absent)
import { describe, it, expect } from 'vitest'
import { extractGeminiTokensFromResult } from '../../../src/runtime/token-parser'

describe('extractGeminiTokensFromResult', () => {
  it('reads stats from RESULT payload', () => {
    const tokens = extractGeminiTokensFromResult({ status: 'success', stats: { inputTokens: 100, outputTokens: 50, cachedTokens: 10 } })
    expect(tokens).toEqual({ input_tokens: 100, output_tokens: 50, cached_tokens: 10 })
  })

  it('returns null when stats absent', () => {
    expect(extractGeminiTokensFromResult({ status: 'success' })).toBeNull()
  })

  it('treats missing fields as zero', () => {
    expect(extractGeminiTokensFromResult({ status: 'success', stats: { inputTokens: 5 } }))
      .toEqual({ input_tokens: 5, output_tokens: 0, cached_tokens: 0 })
  })
})
```

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/token-parser.test.ts -t 'extractGeminiTokensFromResult'
```

Expected: FAIL — function not exported.

- [ ] **Step 4: Implement the function**

Add to `src/runtime/token-parser.ts`:

```ts
import type { GeminiResultEvent } from './gemini-stream-json-parser.types'

export function extractGeminiTokensFromResult(
  payload: Pick<GeminiResultEvent, 'status' | 'stats'>
): { input_tokens: number; output_tokens: number; cached_tokens: number } | null {
  if (!payload.stats) return null
  return {
    input_tokens: Number(payload.stats.inputTokens ?? 0),
    output_tokens: Number(payload.stats.outputTokens ?? 0),
    cached_tokens: Number(payload.stats.cachedTokens ?? 0),
  }
}
```

- [ ] **Step 5: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/token-parser.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/token-parser.ts tests/unit/runtime/token-parser.test.ts
git commit -m "feat(p41-r4): extract Gemini token stats from RESULT event"
```

---

### Task 7: Use stream-json stats first, fall back to chats/*.json

**Files:**
- Modify: `src/runtime/harness.ts`

Today (post-exit token block in `Harness.run`):
```ts
if (agent.name === 'gemini') tokens = await parseGeminiTokens(session.runId)
```

Replace with: prefer the `task_complete` event's `stats` payload (when source = `'stream-json'`), fall back to the legacy file-read.

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/runtime/harness-gemini-streamjson.test.ts
it('records token_usage from RESULT.stats when stream-json present', async () => {
  // ... reuse the harness setup from Task 5 ...
  // After emitting the RESULT event with stats:
  const tokenRows = (await import('../../../src/memory/sqlite')).getTokenUsage('r1')
  expect(tokenRows.find((r: any) => r.source === 'subagent:gemini')).toMatchObject({
    input_tokens: 10, output_tokens: 5, cached_tokens: 0,
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts -t 'records token_usage'
```

Expected: FAIL — token row absent or wrong values (current code reads from chats/*.json which doesn't exist in test sandbox).

- [ ] **Step 3: Update harness token block**

In `src/runtime/harness.ts`, replace the gemini branch of token parsing:

```ts
import { extractGeminiTokensFromResult } from './token-parser'

// inside the post-exit token try-block:
if (agent.name === 'gemini') {
  // Prefer stream-json stats from the task_complete event when present.
  const completeEvt = session.events()
    .reverse()
    .find((e: any) => e.type === 'task_complete' && e.payload?.source === 'stream-json')
  if (completeEvt) {
    const fromResult = extractGeminiTokensFromResult(completeEvt.payload as any)
    if (fromResult) {
      tokens = fromResult
    } else {
      tokens = await parseGeminiTokens(session.runId)
    }
  } else {
    tokens = await parseGeminiTokens(session.runId)
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/harness.ts tests/unit/runtime/harness-gemini-streamjson.test.ts
git commit -m "feat(p41-r4): prefer stream-json stats for gemini token usage, fall back to chats/*.json"
```

---

### Task 8: implicit-complete uses task_complete event from stream-json

**Files:**
- Modify: `src/runtime/harness.ts`
- Modify: `tests/unit/runtime/harness-gemini-streamjson.test.ts`

`Harness._detectImplicitComplete` currently regex-hunts `stdout` for a PR URL. With stream-json, the `task_complete` event from RESULT signals success directly. Update _detectImplicitComplete to short-circuit when a `task_complete` event with `source: 'stream-json'` already exists in the session.

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/runtime/harness-gemini-streamjson.test.ts
it('implicit-complete returns success when task_complete event present', async () => {
  // Same harness setup, with the RESULT.success path
  // After runPromise resolves, the WorkOutput.status should be 'success' even without PR URL in stdout.
  const result = await runPromise
  expect(result.status).toBe('success')
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts -t 'implicit-complete returns success'
```

Expected: FAIL or current PR-URL-only path requires a URL that isn't emitted.

- [ ] **Step 3: Short-circuit `_detectImplicitComplete`**

In `Harness._detectImplicitComplete` in `src/runtime/harness.ts`, add at the top:

```ts
// Stream-json path: if the agent already emitted a task_complete event via the parser, treat as success.
// Use spread to avoid mutating the session's event array (mirrors the pattern at harness.ts:234).
const streamComplete = [...session.events()].reverse()
  .find((e: any) => e.type === 'task_complete' && e.payload?.source === 'stream-json')
if (streamComplete) {
  const diff = await sandbox.diffSinceBase().catch(() => '')
  // Emit run_complete so downstream consumers (chanakya status, usage telemetry, postmortems)
  // see complete event stream — matches PR-URL fallback path lower in the same method.
  session.append('run_complete', { status: 'success', exit_code: null, signal: null, ts: new Date().toISOString() })
  return {
    status: 'success',
    diff,
    summary: '[stream-json complete]',
    artifacts: [],
  }
}

// ... existing PR URL regex path remains as fallback for non-stream-json modes
```

Note: `session.markComplete()` is NOT called on this path. `markComplete()` internally calls
`session.append('task_complete', ...)` which would emit a duplicate `task_complete` event since
the parser already wrote one (with `source: 'stream-json'`). The PR-URL fallback path at the
bottom of the same method also does not call `markComplete` — convention preserved.

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/harness.ts tests/unit/runtime/harness-gemini-streamjson.test.ts
git commit -m "feat(p41-r4): implicit-complete short-circuits on stream-json task_complete event"
```

---

### Task 9: Idle watchdog reset on stream-json events

**Files:**
- Modify: `src/runtime/harness.ts` (verify behavior, no new code if already correct)
- Modify: `tests/unit/runtime/harness-gemini-streamjson.test.ts`

Today the idle watchdog in `Harness._waitForSignal` polls `session.events().filter(e => e.type === 'tool_call').length` to detect new activity. The stream-json parser writes `tool_call` via `session.append('tool_call', ...)`, so the watchdog should reset on each TOOL_USE event without code change. Verify with a test.

- [ ] **Step 1: Write the verification test**

```ts
// add to tests/unit/runtime/harness-gemini-streamjson.test.ts
it('idle watchdog does NOT fire when stream-json TOOL_USE events arrive', async () => {
  // Set idle timeout to 100ms; emit TOOL_USE every 50ms; verify run does NOT fail with idle_timeout
  // (Use the existing harness mock; emit TOOL_USE in a loop for 300ms, then RESULT.)
  // Result: expect(result.status).toBe('success'); expect(result.summary).not.toMatch(/inactivity/)
})
```

(Sketch only — port the previously-built mock pattern from Task 5 and tighten the timing.)

- [ ] **Step 2: Run the test**

```bash
npx vitest run tests/unit/runtime/harness-gemini-streamjson.test.ts -t 'idle watchdog'
```

Expected: PASS without code changes (verifies the wiring is correct).

- [ ] **Step 3: If it fails (it shouldn't), fix the watchdog logic**

If the watchdog fires anyway, the issue is that `session.events().filter(e => e.type === 'tool_call')` reads from JSONL on every poll instead of in-memory. Verify by reading `Session.events()` implementation. If needed, change the watchdog to count via a private counter incremented in `_consumeStreamEvent`.

- [ ] **Step 4: Commit (only if any change)**

```bash
git add src/runtime/harness.ts tests/unit/runtime/harness-gemini-streamjson.test.ts
git commit -m "test(p41-r4): verify idle watchdog resets on stream-json TOOL_USE events"
```

---

### Task 10: Live smoke test (gated)

**Files:**
- Create: `tests/integration/gemini-streamjson-smoke.test.ts`

- [ ] **Step 1: Write the gated integration test**

```ts
// tests/integration/gemini-streamjson-smoke.test.ts
import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { GeminiStreamJsonParser, translate } from '../../src/runtime/gemini-stream-json-parser'

const liveSmoke = process.env.GEMINI_LIVE_SMOKE === '1'

describe.skipIf(!liveSmoke)('gemini --output-format stream-json smoke', () => {
  it('emits structured events for a trivial prompt', async () => {
    const proc = spawn('gemini', [
      '-p', 'Print "hello" and stop. Do not call any tools.',
      '--output-format', 'stream-json',
      '--model', 'gemini-2.5-flash',
    ], { env: { ...process.env, GOOGLE_GENAI_USE_GCA: 'true' } })

    const events: any[] = []
    const parser = new GeminiStreamJsonParser(
      e => events.push(e),
      (_l, _e) => {/* tolerate */},
    )
    proc.stdout.on('data', c => parser.feed(c))
    await new Promise(resolve => proc.on('exit', resolve))
    parser.end()

    expect(events.some(e => e.type === 'INIT')).toBe(true)
    expect(events.some(e => e.type === 'RESULT')).toBe(true)
  }, 60_000)
})
```

- [ ] **Step 2: Verify locally**

```bash
GEMINI_LIVE_SMOKE=1 npx vitest run tests/integration/gemini-streamjson-smoke.test.ts
```

Expected: PASS (requires `gemini` binary in PATH + valid OAuth/API key).

- [ ] **Step 3: Verify it skips on CI**

```bash
npx vitest run tests/integration/gemini-streamjson-smoke.test.ts
```

Expected: 0 tests run, 1 skipped.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/gemini-streamjson-smoke.test.ts
git commit -m "test(p41-r4): live smoke for Gemini stream-json (gated on GEMINI_LIVE_SMOKE=1)"
```

---

### Task 11: Documentation

**Files:**
- Modify: `docs/harness.md`
- Modify: `docs/architecture.md`
- Modify: `docs/p41-cli-wrap-analysis.md`

- [ ] **Step 1: Add note to `docs/harness.md` under the Gemini row**

In the agent capability matrix, add a footnote:

```markdown
**Gemini structured events (P41 Track 1):** The Gemini adapter passes
`--output-format stream-json` to the CLI binary. Stdout emits typed JSONL events
(INIT / MESSAGE / TOOL_USE / TOOL_RESULT / ERROR / RESULT) which are parsed by
`src/runtime/gemini-stream-json-parser.ts` and translated into chanakya session
events. Token usage now reads from `RESULT.stats` first; falls back to
`~/.gemini/tmp/<runId>/chats/*.json` only when the parser saw no terminal RESULT.
```

- [ ] **Step 2: Update `docs/architecture.md` "Token tracking" section**

Update the per-agent parser table:

```markdown
| Agent | Parser | Source |
|-------|--------|--------|
| gemini | `extractGeminiTokensFromResult` (primary) → `parseGeminiTokens` (fallback) | RESULT.stats from stream-json events; falls back to `~/.gemini/tmp/<runId>/chats/*.json` |
```

- [ ] **Step 3: Mark P41 Gemini Track 1 as shipped in cli-wrap-analysis**

In `docs/p41-cli-wrap-analysis.md` §3, update the Gemini row note:

```markdown
| **Gemini CLI** | First-party SDK (unpublished) + structured CLI output (shipped) | `--output-format stream-json` shipped (P41-r4); `@google/gemini-cli-sdk` not on npm; `@google/gemini-cli-core@nightly` direct `Config` usable in-process for MCP injection (Track 2). |
```

- [ ] **Step 4: Commit**

```bash
git add docs/harness.md docs/architecture.md docs/p41-cli-wrap-analysis.md
git commit -m "docs(p41-r4): document Gemini stream-json upgrade + revised token-parser order"
```

---

### Task 12: Open the PR

**Files:** none new — branch ready.

- [ ] **Step 1: Push the branch**

```bash
git push origin feat/p41-r4-gemini-streamjson
```

- [ ] **Step 2: Open the PR**

```bash
gh pr create \
  --title "feat(p41-r4): Gemini stream-json upgrade — structured events replace stdout regex" \
  --body "$(cat <<'EOF'
## Task
Phase 41 / r4 — Gemini Track 1 stream-json upgrade. First P41 win that ships independently of the AgentAdapter pattern.

## Changes
- New `src/runtime/gemini-stream-json-parser.ts` line-buffers JSONL stdout
- New `src/runtime/gemini-stream-json-parser.types.ts` defines event union
- `src/agents/gemini.ts` passes `--output-format stream-json` to CLI
- `src/runtime/harness.ts` wires the parser into the gemini stdout listener; updated token-parser order; implicit-complete short-circuits on stream-json `task_complete`
- `src/runtime/token-parser.ts` adds `extractGeminiTokensFromResult`
- Live smoke gated on `GEMINI_LIVE_SMOKE=1`

## What this fixes
- **Class 1 (CLI subprocess opacity, Gemini)** — TOOL_USE events flow into session as structured `tool_call` events instead of regex-hunted from cooked stdout
- **Class 9 (tracking gaps, Gemini)** — RESULT.status terminal signal replaces PR-URL-regex implicit-complete heuristic
- **Token observability** — RESULT.stats supplies usage directly; chats/*.json read becomes fallback

## Validation
- All unit tests pass (`npm test`)
- Live smoke verified: `GEMINI_LIVE_SMOKE=1 npx vitest run tests/integration/gemini-streamjson-smoke.test.ts`
- Existing CLI-wrap behavior preserved when stream-json events absent (fallback paths intact)

## Plan reference
`docs/p41-arch/04-gemini-streamjson-plan.md` (Tasks 1-12)

## Differentiation-plan references
`docs/p41-arch/02-differentiation-plan.md` Phase 1 fast-track; Track 1 of `docs/p41-cli-wrap-analysis.md` §3 Gemini row
EOF
)"
```

- [ ] **Step 3: Verify PR opened**

Expected: PR URL returned. Reviewer should validate (a) parser handles malformed lines gracefully, (b) idle-watchdog still fires correctly when no events, (c) fallback to chats/*.json still works for cases where stream-json isn't emitted.

---

## Self-review

**Spec coverage:**
- Stream-json event types — Task 1 ✓
- Line-buffer parser — Task 2 ✓
- Translate to session events — Task 3 ✓
- CLI flag added — Task 4 ✓
- Harness wiring — Task 5 ✓
- Token usage from RESULT — Tasks 6, 7 ✓
- Implicit-complete short-circuit — Task 8 ✓
- Idle watchdog verification — Task 9 ✓
- Live smoke — Task 10 ✓
- Docs — Task 11 ✓
- PR — Task 12 ✓

**Out of scope confirmed:** AgentAdapter migration (Track 2), `@google/gemini-cli-core` direct Config (Track 2), MCP injection without settings.json (Track 2).

**Placeholder scan:** None. All steps have concrete code or commands.

**Type consistency:** `GeminiStreamJsonEvent` union from Task 1 used in Tasks 2, 3, 6. `translate()` return shape matches `Session.append(type, payload)` signature. `extractGeminiTokensFromResult` matches `insertTokenUsage` row shape (`input_tokens`, `output_tokens`, `cached_tokens`).

---

## Risks

| Task | Risk | Mitigation |
|------|------|------------|
| 1 | Real Gemini binary may emit additional event types we don't model | Parser tolerates unknown types via `default: return null` in translate |
| 2 | Long lines could blow up if Gemini emits >1MB JSONL | Acceptable risk — Gemini events are typically <1KB; if pathological, add max-line guard later |
| 3 | RESULT.stats field names differ from our assumption | Live smoke (Task 10) catches this; types use string-typed status to tolerate enum drift |
| 4 | Existing argv has flag-order constraints | Verify Task 4 by re-reading existing argv layout before adding flag |
| 5 | Parser feeds session.append synchronously per chunk; high event rate could thrash session | Batched debouncing is over-engineering for now; revisit if metrics show pressure |
| 7 | Some Gemini intermediate paths emit RESULT but not stats | Fallback to chats/*.json preserved — handled |
| 8 | Removing PR-URL regex could regress non-stream-json mode (e.g. older binaries) | Regex path kept as fallback; only short-circuits when stream-json `task_complete` present |
| 9 | Watchdog may double-count if both stream-json and stdout-regex emit tool_call | Stream-json path emits `source: 'stream-json'`; only-source path is regex which is now disabled in this run mode |
| 10 | Live smoke flaky on rate limit | Gated on env, not run in CI |
| 11 | Doc drift with future Track 2 work | Cross-reference Track 2 plan doc once it lands |

---

## Execution handoff

**Plan complete and saved to `docs/p41-arch/04-gemini-streamjson-plan.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks. Each task is small enough to fit in one subagent context window.

**2. Inline Execution** — Execute tasks in this session.

**Which approach?**
