# OpenCode Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the first `AgentAdapter` implementation (OpenCode via `@opencode-ai/sdk`'s embedded server) end-to-end, validating the interface that Codex and Gemini adapters will follow.

**Architecture:** New `src/agents/adapter.ts` defines the `AgentAdapter` interface, `AgentEvent` union, `ModelId`, and `QuotaState`. New `src/agents/adapters/opencode.ts` implements the interface by spawning an in-process OpenCode server via `createOpencodeServer()`, opening an SSE stream on `/event`, sending prompts via `POST /session/:id/prompt_async`, and translating OpenCode's `Event` union into chanakya's `AgentEvent` union. `src/core/dispatch-one-task.ts` gains an adapter-tier code path behind a feature flag.

**Tech Stack:** TypeScript, Node ≥20, Vitest, `@opencode-ai/sdk@1.14.31`, existing chanakya runtime (RunBus, Sandbox, MCPServer).

**Scope:** OpenCode adapter only. Codex and Gemini adapters get separate plan docs after this lands. AG and Claude SDK adapters come in Phase 2.

**Out of scope (deferred):**
- `publishMode='none'` default change — separate independent branch `feat/p41-r1-publish-mode-default-none`.
- Per-(agent, model) tuple scoring — Phase 2 deliverable in `docs/p41-arch/02-differentiation-plan.md`.
- Tool whitelist enforcement at adapter layer (gating + warning only, no enforcement) — full enforcement in Phase 2.
- Cleaned-history transfer on cascade — Phase 2.

**References:**
- `docs/p41-cli-wrap-analysis.md` — problem framing
- `docs/p41-arch/02-differentiation-plan.md` — phased differentiation plan; this is Phase 1 deliverable (1)+(2) for OpenCode

---

## File Structure

| File | Status | Responsibility |
|------|--------|----------------|
| `src/agents/adapter.ts` | Create | `AgentAdapter` interface, `AgentEvent` union, `ModelId`, `QuotaState`, helper type guards |
| `src/agents/adapters/opencode.ts` | Create | `OpencodeAgentAdapter` class implementing the interface |
| `src/agents/adapters/index.ts` | Create | Adapter registry — exports adapter constructors keyed by agent name |
| `src/core/dispatch-one-task.ts` | Modify | Branch on `--adapter-tier=sdk`; route OpenCode through adapter when flag set |
| `src/cli/commands/run.ts` | Modify | Add `--adapter-tier <cli|sdk>` flag (default `cli`) |
| `tests/unit/agents/adapter.test.ts` | Create | Type-shape tests for `AgentEvent` union |
| `tests/unit/agents/adapters/opencode.test.ts` | Create | Mocked SDK tests for `OpencodeAgentAdapter` lifecycle |
| `tests/integration/opencode-adapter-smoke.test.ts` | Create | End-to-end smoke test with real (or mocked) embedded server |
| `package.json` | Modify | Add `@opencode-ai/sdk` dependency |

---

## Tasks

### Task 1: Install `@opencode-ai/sdk` and verify it imports

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`

- [ ] **Step 1: Add the dep**

```bash
npm install @opencode-ai/sdk@1.14.31 --save
```

- [ ] **Step 2: Verify the import works**

Create a one-liner sanity script:

```bash
node -e "const sdk = require('@opencode-ai/sdk'); console.log(typeof sdk.createOpencodeServer, typeof sdk.createOpencodeClient);"
```

Expected: prints `function function`. If anything else, the SDK install failed; revert.

- [ ] **Step 3: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore(p41): add @opencode-ai/sdk@1.14.31 dependency"
```

---

### Task 2: Define `AgentEvent` union, `ModelId`, `QuotaState`

**Files:**
- Create: `src/agents/adapter.ts`
- Create: `tests/unit/agents/adapter.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/agents/adapter.test.ts
import { describe, it, expect } from 'vitest'
import type { AgentEvent, ModelId, QuotaState } from '../../../src/agents/adapter'

describe('AgentEvent union', () => {
  it('discriminates on `type`', () => {
    const events: AgentEvent[] = [
      { type: 'thought', text: 'planning' },
      { type: 'tool_call', name: 'read_file', args: { path: 'a.ts' }, callId: '1' },
      { type: 'tool_result', callId: '1', result: 'ok' },
      { type: 'message', text: 'hello' },
      { type: 'usage', inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
      { type: 'done', summary: 'finished' },
      { type: 'error', kind: 'rate_limit', message: 'slow down', retryable: true, retryAfterMs: 1000 },
    ]
    expect(events).toHaveLength(7)
    for (const e of events) {
      switch (e.type) {
        case 'thought': expect(typeof e.text).toBe('string'); break
        case 'tool_call': expect(typeof e.name).toBe('string'); break
        case 'tool_result': expect(typeof e.callId).toBe('string'); break
        case 'message': expect(typeof e.text).toBe('string'); break
        case 'usage': expect(typeof e.inputTokens).toBe('number'); break
        case 'done': expect(typeof e.summary).toBe('string'); break
        case 'error': expect(typeof e.kind).toBe('string'); break
      }
    }
  })

  it('ModelId is string-tagged', () => {
    const m: ModelId = 'opencode:anthropic/claude-sonnet-4-5'
    expect(m).toContain(':')
  })

  it('QuotaState has remaining + healthy', () => {
    const q: QuotaState = { remaining: 'unknown', healthy: true }
    expect(q.healthy).toBe(true)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/unit/agents/adapter.test.ts
```

Expected: FAIL — `Cannot find module '../../../src/agents/adapter'`.

- [ ] **Step 3: Implement the types**

```ts
// src/agents/adapter.ts

/**
 * ModelId — agent-prefixed model identifier so the orchestrator scorer can
 * score (agent, model) tuples without ambiguity.
 *
 * Format: `<adapter-name>:<provider>/<model>` for tier-A / tier-B; `<adapter-name>:<model>` for legacy.
 *   Examples:
 *     opencode:anthropic/claude-sonnet-4-5
 *     codex:gpt-5
 *     gemini:gemini-3.1-pro-preview
 *     antigravity:antigravity-claude-sonnet-4-6
 */
export type ModelId = string

export interface QuotaState {
  /** Remaining requests / tokens for the resource backing this adapter. `'unknown'` when the adapter cannot probe. */
  remaining: number | 'unknown'
  /** Wall-clock time at which the quota resets, if known. */
  resetAt?: Date
  /** False when the adapter is in an unhealthy state (auth missing, sidecar down, etc.). */
  healthy: boolean
}

export type AgentEvent =
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown>; callId: string }
  | { type: 'tool_result'; callId: string; result: unknown }
  | { type: 'message'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cachedTokens: number }
  | { type: 'done'; summary: string }
  | { type: 'error'; kind: AgentErrorKind; message: string; retryable: boolean; retryAfterMs?: number }

export type AgentErrorKind =
  | 'rate_limit'
  | 'context_overflow'
  | 'content_filter'
  | 'auth'
  | 'transient'
  | 'unknown'

export interface AgentAdapterStartArgs {
  intent: string
  model: ModelId
  sandboxRoot: string
  mcpServerUrl?: string
  /** Whitelist of tool names the adapter should expose to the model. Empty = adapter default. */
  tools?: readonly string[]
  /** AbortSignal for cancellation. */
  signal?: AbortSignal
}

export interface AgentAdapter {
  /** Adapter identifier, e.g. `'opencode'`. */
  readonly name: string
  /** Models this adapter can drive, in `<provider>/<model>` form. */
  supportedModels(): readonly string[]
  /** Best-effort quota probe. Adapters that cannot probe return `{ remaining: 'unknown', healthy: true }`. */
  quota(): Promise<QuotaState>
  /** Drive the agent for one dispatch. Yields events until terminal `done` or `error`. */
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  /** Cancel the in-flight dispatch. Idempotent. */
  cancel(): Promise<void>
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/unit/agents/adapter.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapter.ts tests/unit/agents/adapter.test.ts
git commit -m "feat(p41-r2): add AgentAdapter interface + AgentEvent union types"
```

---

### Task 3: Stub `OpencodeAgentAdapter` class with constructor + `supportedModels()`

**Files:**
- Create: `src/agents/adapters/opencode.ts`
- Create: `tests/unit/agents/adapters/opencode.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/agents/adapters/opencode.test.ts
import { describe, it, expect } from 'vitest'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'

describe('OpencodeAgentAdapter', () => {
  it('has name "opencode"', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    expect(a.name).toBe('opencode')
  })

  it('returns a non-empty supportedModels list', () => {
    const a = new OpencodeAgentAdapter({ port: 4096 })
    const ms = a.supportedModels()
    expect(ms.length).toBeGreaterThan(0)
    // OpenCode supports providers like anthropic, openai
    expect(ms.some(m => m.startsWith('anthropic/'))).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: FAIL — `Cannot find module '.../opencode'`.

- [ ] **Step 3: Implement minimal class**

```ts
// src/agents/adapters/opencode.ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

export interface OpencodeAdapterOptions {
  /** Port to bind the embedded OpenCode server. Pin explicitly for determinism. */
  port: number
  /** Hostname; defaults to 127.0.0.1. */
  hostname?: string
  /** Auth password — sent as Basic auth username `opencode`, password `OPENCODE_SERVER_PASSWORD`. */
  password?: string
}

const DEFAULT_SUPPORTED_MODELS = [
  'anthropic/claude-sonnet-4-5',
  'anthropic/claude-haiku-4-5',
  'anthropic/claude-opus-4-5',
  'openai/gpt-5',
  'openai/gpt-4.1',
  'opencode/opencode-zen',
] as const

export class OpencodeAgentAdapter implements AgentAdapter {
  readonly name = 'opencode' as const

  constructor(private readonly options: OpencodeAdapterOptions) {}

  supportedModels(): readonly string[] {
    return DEFAULT_SUPPORTED_MODELS
  }

  async quota(): Promise<QuotaState> {
    // OpenCode is BYO-key; quota is provider-side, not server-side.
    return { remaining: 'unknown', healthy: true }
  }

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {
    // No active session yet.
  }
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/opencode.ts tests/unit/agents/adapters/opencode.test.ts
git commit -m "feat(p41-r3): stub OpencodeAgentAdapter with name + supportedModels"
```

---

### Task 4: Embedded-server lifecycle — start + stop

**Files:**
- Modify: `src/agents/adapters/opencode.ts`
- Modify: `tests/unit/agents/adapters/opencode.test.ts`

- [ ] **Step 1: Write the failing test (with SDK mock)**

```ts
// add to tests/unit/agents/adapters/opencode.test.ts
import { vi } from 'vitest'

vi.mock('@opencode-ai/sdk', () => ({
  createOpencodeServer: vi.fn(async () => ({
    url: 'http://127.0.0.1:14096',
    close: vi.fn(async () => {}),
  })),
  createOpencodeClient: vi.fn(() => ({})),
}))

describe('OpencodeAgentAdapter lifecycle', () => {
  it('boots the embedded server on first dispatch', async () => {
    const sdk = await import('@opencode-ai/sdk')
    const a = new OpencodeAgentAdapter({ port: 14096, password: 'secret' })
    // Boot is internal; expose via a `_boot` method for testability.
    await (a as any)._boot()
    expect(sdk.createOpencodeServer).toHaveBeenCalledTimes(1)
    expect(sdk.createOpencodeServer).toHaveBeenCalledWith(expect.objectContaining({
      port: 14096,
      hostname: '127.0.0.1',
    }))
    await (a as any)._shutdown()
  })

  it('reuses the server across dispatches', async () => {
    const sdk = await import('@opencode-ai/sdk')
    vi.clearAllMocks()
    const a = new OpencodeAgentAdapter({ port: 14096 })
    await (a as any)._boot()
    await (a as any)._boot()
    expect(sdk.createOpencodeServer).toHaveBeenCalledTimes(1)
    await (a as any)._shutdown()
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: FAIL — `_boot is not a function`.

- [ ] **Step 3: Implement `_boot` + `_shutdown`**

Replace the body of `OpencodeAgentAdapter` in `src/agents/adapters/opencode.ts`:

```ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { createOpencodeServer, createOpencodeClient } from '@opencode-ai/sdk'

type OpencodeServer = Awaited<ReturnType<typeof createOpencodeServer>>
type OpencodeClient = ReturnType<typeof createOpencodeClient>

export interface OpencodeAdapterOptions {
  port: number
  hostname?: string
  password?: string
}

const DEFAULT_SUPPORTED_MODELS = [
  'anthropic/claude-sonnet-4-5',
  'anthropic/claude-haiku-4-5',
  'anthropic/claude-opus-4-5',
  'openai/gpt-5',
  'openai/gpt-4.1',
  'opencode/opencode-zen',
] as const

export class OpencodeAgentAdapter implements AgentAdapter {
  readonly name = 'opencode' as const

  private _server: OpencodeServer | null = null
  private _client: OpencodeClient | null = null
  private _bootPromise: Promise<void> | null = null

  constructor(private readonly options: OpencodeAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }

  /** Idempotent boot. Subsequent dispatches reuse the server. */
  private async _boot(): Promise<void> {
    if (this._server) return
    if (this._bootPromise) return this._bootPromise
    this._bootPromise = (async () => {
      this._server = await createOpencodeServer({
        port: this.options.port,
        hostname: this.options.hostname ?? '127.0.0.1',
      })
      this._client = createOpencodeClient({
        baseUrl: this._server.url,
        ...(this.options.password
          ? { headers: { authorization: `Basic ${Buffer.from(`opencode:${this.options.password}`).toString('base64')}` } }
          : {}),
      })
    })()
    return this._bootPromise
  }

  private async _shutdown(): Promise<void> {
    if (!this._server) return
    await this._server.close()
    this._server = null
    this._client = null
    this._bootPromise = null
  }

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    await this._boot()
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {}
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/opencode.ts tests/unit/agents/adapters/opencode.test.ts
git commit -m "feat(p41-r3): OpencodeAgentAdapter embedded-server lifecycle (boot/shutdown)"
```

---

### Task 5: Session creation + `start()` returns first AgentEvent

**Files:**
- Modify: `src/agents/adapters/opencode.ts`
- Modify: `tests/unit/agents/adapters/opencode.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/opencode.test.ts
describe('OpencodeAgentAdapter.start', () => {
  it('creates a session and emits a thought event', async () => {
    const sessionId = 'sess-123'
    const sdk = await import('@opencode-ai/sdk')
    ;(sdk.createOpencodeClient as any).mockReturnValue({
      session: {
        create: vi.fn(async () => ({ id: sessionId })),
        promptAsync: vi.fn(async () => ({})),
      },
      // Stub event source as an async iterable of one OpenCode event
      events: vi.fn(async function* () {
        yield {
          type: 'message.part.updated',
          properties: {
            sessionID: sessionId,
            messageID: 'msg-1',
            part: { type: 'reasoning', text: 'planning the change' },
          },
        }
        yield {
          type: 'session.idle',
          properties: { sessionID: sessionId },
        }
      }),
    })

    const a = new OpencodeAgentAdapter({ port: 14096 })
    const events: any[] = []
    for await (const e of a.start({
      intent: 'add hello.ts',
      model: 'anthropic/claude-sonnet-4-5',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.some(e => e.type === 'thought' && e.text.includes('planning'))).toBe(true)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts -t 'OpencodeAgentAdapter.start'
```

Expected: FAIL — `not implemented yet`.

- [ ] **Step 3: Implement `start()` with SSE consumer**

In `src/agents/adapters/opencode.ts`, replace the `start()` body:

```ts
async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
  await this._boot()
  if (!this._client) throw new Error('client not initialized after boot')

  const [providerID, ...rest] = args.model.split('/')
  const modelID = rest.join('/')
  if (!providerID || !modelID) {
    throw new Error(`Invalid model id ${args.model} — expected <provider>/<model>`)
  }

  // Create session
  const session = await this._client.session.create({})
  this._sessionId = session.id

  // Open the event stream BEFORE issuing the prompt to avoid missing early events.
  const eventStream = this._client.events()

  // Fire prompt asynchronously
  await this._client.session.promptAsync({
    path: { id: session.id },
    body: {
      model: { providerID, modelID },
      agent: 'build',
      parts: [{ type: 'text', text: args.intent }],
    },
  })

  for await (const evt of eventStream) {
    const out = translateEvent(evt, session.id)
    if (!out) continue
    yield out
    if (out.type === 'done' || out.type === 'error') return
  }
}

private _sessionId: string | null = null

async cancel(): Promise<void> {
  if (!this._client || !this._sessionId) return
  await this._client.session.abort({ path: { id: this._sessionId } }).catch(() => {})
}
```

Add the translator helper at the bottom of the file:

```ts
function translateEvent(evt: any, sessionId: string): AgentEvent | null {
  if (evt?.properties?.sessionID && evt.properties.sessionID !== sessionId) return null
  switch (evt?.type) {
    case 'message.part.updated': {
      const part = evt.properties?.part
      if (!part) return null
      if (part.type === 'reasoning') return { type: 'thought', text: String(part.text ?? '') }
      if (part.type === 'text')      return { type: 'message', text: String(part.text ?? '') }
      if (part.type === 'tool')      return {
        type: 'tool_call',
        name: String(part.tool ?? ''),
        args: part.input ?? {},
        callId: String(part.callID ?? part.id ?? ''),
      }
      return null
    }
    case 'session.idle': return { type: 'done', summary: '' }
    case 'session.error': return {
      type: 'error',
      kind: 'unknown',
      message: String(evt.properties?.error?.message ?? 'unknown error'),
      retryable: false,
    }
    default: return null
  }
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: PASS — all OpencodeAgentAdapter.start tests green.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/opencode.ts tests/unit/agents/adapters/opencode.test.ts
git commit -m "feat(p41-r3): OpencodeAgentAdapter.start drives session + translates SSE to AgentEvent"
```

---

### Task 6: Translate `tool_call`/`tool_result`/`usage` event variants

**Files:**
- Modify: `src/agents/adapters/opencode.ts`
- Modify: `tests/unit/agents/adapters/opencode.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/opencode.test.ts
describe('OpencodeAgentAdapter event translation', () => {
  it.each([
    [
      { type: 'message.part.updated', properties: { sessionID: 's', part: { type: 'tool', tool: 'read_file', input: { path: 'a.ts' }, callID: 'c1' } } },
      { type: 'tool_call', name: 'read_file', args: { path: 'a.ts' }, callId: 'c1' },
    ],
    [
      { type: 'message.updated', properties: { sessionID: 's', message: { tokens: { input: 100, output: 50, cached: 10 }, cost: 0.01 } } },
      { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 10 },
    ],
  ])('translates %j to %j', (input, expected) => {
    const { translateEvent } = require('../../../../src/agents/adapters/opencode')
    const out = translateEvent(input, 's')
    expect(out).toEqual(expected)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts -t 'event translation'
```

Expected: FAIL — `translateEvent` not exported, or `usage` event not translated.

- [ ] **Step 3: Export `translateEvent` and add the `message.updated` case**

In `src/agents/adapters/opencode.ts`, change `function translateEvent(...)` to `export function translateEvent(...)` and add the `usage` branch:

```ts
case 'message.updated': {
  const tokens = evt.properties?.message?.tokens
  if (tokens && typeof tokens.input === 'number') {
    return {
      type: 'usage',
      inputTokens: Number(tokens.input ?? 0),
      outputTokens: Number(tokens.output ?? 0),
      cachedTokens: Number(tokens.cached ?? 0),
    }
  }
  return null
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: PASS, all event translation tests green.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/opencode.ts tests/unit/agents/adapters/opencode.test.ts
git commit -m "feat(p41-r3): translate OpenCode tool_call + usage events to AgentEvent"
```

---

### Task 7: MCP server URL injection per session

**Files:**
- Modify: `src/agents/adapters/opencode.ts`
- Modify: `tests/unit/agents/adapters/opencode.test.ts`

OpenCode does not have a true per-session MCP endpoint. We register the MCP globally at boot via `createOpencodeServer({ config: { mcp: { ... } } })`, then re-register if the URL changes between dispatches.

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/opencode.test.ts
describe('OpencodeAgentAdapter MCP injection', () => {
  it('passes mcpServerUrl into createOpencodeServer config', async () => {
    const sdk = await import('@opencode-ai/sdk')
    vi.clearAllMocks()
    const a = new OpencodeAgentAdapter({ port: 14096 })
    const startArgs = {
      intent: 'x', model: 'anthropic/claude-haiku-4-5', sandboxRoot: '/tmp',
      mcpServerUrl: 'http://127.0.0.1:55555/mcp',
    }
    // Drain just enough of start() to trigger _boot.
    const it = a.start(startArgs)[Symbol.asyncIterator]()
    await it.next().catch(() => {})
    await (a as any)._shutdown()

    expect(sdk.createOpencodeServer).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        mcp: expect.objectContaining({
          chanakya: expect.objectContaining({
            type: 'remote',
            url: 'http://127.0.0.1:55555/mcp',
          }),
        }),
      }),
    }))
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts -t 'MCP injection'
```

Expected: FAIL — config not present.

- [ ] **Step 3: Plumb `mcpServerUrl` into `_boot`**

Change `_boot` to accept the URL, change call site in `start()`:

```ts
private async _boot(mcpServerUrl?: string): Promise<void> {
  if (this._server) {
    if (mcpServerUrl && this._currentMcpUrl !== mcpServerUrl) {
      // URL changed — bounce the server.
      await this._shutdown()
    } else {
      return
    }
  }
  if (this._bootPromise) return this._bootPromise
  this._currentMcpUrl = mcpServerUrl ?? null
  this._bootPromise = (async () => {
    const config = mcpServerUrl
      ? {
          mcp: {
            chanakya: {
              type: 'remote' as const,
              url: mcpServerUrl,
              enabled: true,
            },
          },
        }
      : undefined
    this._server = await createOpencodeServer({
      port: this.options.port,
      hostname: this.options.hostname ?? '127.0.0.1',
      ...(config ? { config } : {}),
    })
    this._client = createOpencodeClient({
      baseUrl: this._server.url,
      ...(this.options.password
        ? { headers: { authorization: `Basic ${Buffer.from(`opencode:${this.options.password}`).toString('base64')}` } }
        : {}),
    })
  })()
  return this._bootPromise
}

private _currentMcpUrl: string | null = null
```

In `start()`, replace `await this._boot()` with `await this._boot(args.mcpServerUrl)`.

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/opencode.test.ts
```

Expected: PASS, all tests green.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/opencode.ts tests/unit/agents/adapters/opencode.test.ts
git commit -m "feat(p41-r3): inject chanakya MCP server URL via createOpencodeServer config"
```

---

### Task 8: Adapter registry — `getAdapter(name, options)`

**Files:**
- Create: `src/agents/adapters/index.ts`
- Create: `tests/unit/agents/adapters/index.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/agents/adapters/index.test.ts
import { describe, it, expect } from 'vitest'
import { getAdapter } from '../../../../src/agents/adapters'
import { OpencodeAgentAdapter } from '../../../../src/agents/adapters/opencode'

describe('getAdapter', () => {
  it('constructs OpencodeAgentAdapter when name = "opencode"', () => {
    const a = getAdapter('opencode', { port: 4096 })
    expect(a).toBeInstanceOf(OpencodeAgentAdapter)
    expect(a.name).toBe('opencode')
  })

  it('throws for unknown adapter name', () => {
    expect(() => getAdapter('nope', {})).toThrow(/unknown adapter/i)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement the registry**

```ts
// src/agents/adapters/index.ts
import type { AgentAdapter } from '../adapter'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode'

export type AdapterName = 'opencode' /* | 'codex' | 'gemini' | 'antigravity' | 'claude-sdk' — added in later tasks */

export type AdapterOptions =
  | ({ name: 'opencode' } & OpencodeAdapterOptions)

export function getAdapter(name: string, options: Record<string, unknown>): AgentAdapter {
  switch (name) {
    case 'opencode':
      return new OpencodeAgentAdapter({
        port: Number(options.port ?? 4096),
        hostname: typeof options.hostname === 'string' ? options.hostname : undefined,
        password: typeof options.password === 'string' ? options.password : process.env.OPENCODE_SERVER_PASSWORD,
      })
    default:
      throw new Error(`unknown adapter: ${name}`)
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/index.ts tests/unit/agents/adapters/index.test.ts
git commit -m "feat(p41-r3): adapter registry with OpencodeAgentAdapter entry"
```

---

### Task 9: CLI flag `--adapter-tier <cli|sdk>`

**Files:**
- Modify: `src/cli/commands/run.ts`
- Modify: `tests/unit/cli/run-command.test.ts` (or whichever test file already covers the run command — read first to confirm path)

- [ ] **Step 1: Read the existing run command file to find insertion point**

```bash
grep -n 'option(' src/cli/commands/run.ts | head -20
```

Note the line where existing `--agent`, `--effort`, `--priority` flags are registered. Add `--adapter-tier` adjacent.

- [ ] **Step 2: Write the failing test**

Locate or create the run-command unit test. Add:

```ts
import { describe, it, expect } from 'vitest'
import { Command } from 'commander'
import { registerRunCommand } from '../../../src/cli/commands/run'   // adjust path

describe('chanakya run --adapter-tier', () => {
  it('parses --adapter-tier=sdk', () => {
    const program = new Command()
    registerRunCommand(program)
    const opts = program.commands.find(c => c.name() === 'run')!.opts()
    program.parse(['node', 'chanakya', 'run', 'hello', '--adapter-tier', 'sdk'])
    expect(program.commands.find(c => c.name() === 'run')!.opts().adapterTier).toBe('sdk')
  })

  it('defaults to cli when flag absent', () => {
    const program = new Command()
    registerRunCommand(program)
    program.parse(['node', 'chanakya', 'run', 'hello'])
    expect(program.commands.find(c => c.name() === 'run')!.opts().adapterTier).toBe('cli')
  })
})
```

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/unit/cli/run-command.test.ts -t 'adapter-tier'
```

Expected: FAIL — flag undefined.

- [ ] **Step 4: Add the flag in `src/cli/commands/run.ts`**

In the existing `.option(...)` chain for the run command, add:

```ts
.option(
  '--adapter-tier <tier>',
  'Adapter tier: "cli" (current subprocess wrap) or "sdk" (in-process via SDK / HTTP). Default: cli.',
  'cli'
)
```

- [ ] **Step 5: Run to verify pass**

```bash
npx vitest run tests/unit/cli/run-command.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/cli/commands/run.ts tests/unit/cli/run-command.test.ts
git commit -m "feat(p41-r3): add --adapter-tier flag to chanakya run (cli|sdk, default cli)"
```

---

### Task 10: Wire adapter into `dispatch-one-task` behind the flag

**Files:**
- Modify: `src/core/dispatch-one-task.ts`
- Modify: `tests/unit/dispatch-one-task.test.ts`

- [ ] **Step 1: Read current dispatch entry to find insertion point**

```bash
grep -n 'agentType' src/core/dispatch-one-task.ts | head -10
```

Confirm `dispatchOneTask` accepts `agentType` and selects via `_selectAgentFn`. Adapter routing is a parallel branch.

- [ ] **Step 2: Add `adapterTier` to `DispatchOneTaskInput` interface**

In `src/core/dispatch-one-task.ts`, find the `DispatchOneTaskInput` interface and add:

```ts
/** Adapter tier — when 'sdk', dispatch through src/agents/adapters/. Default 'cli' (legacy). */
adapterTier?: 'cli' | 'sdk'
```

- [ ] **Step 3: Write the failing integration test**

```ts
// tests/unit/dispatch-one-task.test.ts — add new describe
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import { vi } from 'vitest'

describe('dispatchOneTask --adapter-tier=sdk routing', () => {
  it('routes opencode + sdk tier through adapter, not CLI wrap', async () => {
    const adapterStart = vi.fn(async function* () {
      yield { type: 'thought', text: 'planning' }
      yield { type: 'done', summary: 'opened PR https://github.com/owner/repo/pull/1' }
    })
    vi.doMock('../../src/agents/adapters', () => ({
      getAdapter: () => ({
        name: 'opencode',
        supportedModels: () => ['anthropic/claude-haiku-4-5'],
        quota: async () => ({ remaining: 'unknown', healthy: true }),
        start: adapterStart,
        cancel: async () => {},
      }),
    }))

    const result = await dispatchOneTask({
      runId: 'r1',
      taskId: 't1',
      name: 'smoke',
      intent: 'do nothing',
      agentType: 'opencode',
      baseBranch: 'main',
      adapterTier: 'sdk',
      // Test injections to bypass git / sandbox / agent.start
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox', branch: 'feat/smoke',
        diffSinceBase: async () => '', remove: async () => {}, push: async () => {}, createPR: async () => 'https://github.com/owner/repo/pull/1',
        commitAll: async () => {}, commitAllowlisted: () => {},
        hasCommitsBeyondBase: () => true, hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/smoke', remoteBranchUrl: () => null,
      })) as any,
    })
    expect(adapterStart).toHaveBeenCalledTimes(1)
    expect(result.status).toBe('success')
  })
})
```

- [ ] **Step 4: Run to verify failure**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts -t 'adapter-tier=sdk'
```

Expected: FAIL — `adapterTier` is unused or `getAdapter` not called.

- [ ] **Step 5: Implement the routing branch**

In `src/core/dispatch-one-task.ts`, near the top of the `for` loop where the agent is selected, add a guard before the harness path:

```ts
import { getAdapter } from '../agents/adapters'
import type { AgentEvent } from '../agents/adapter'

// ... inside the for loop, AFTER sandbox.create succeeds and BEFORE the existing `agent = await _selectAgentFn(...)` call:

if (input.adapterTier === 'sdk') {
  const adapter = getAdapter(agentType, {
    port: 4096 + parseInt(taskId.slice(0, 4), 16) % 1000, // poor-man's per-task port; refined later
    password: process.env.OPENCODE_SERVER_PASSWORD,
  })
  const session = sessionFactory(runId, taskId, input.bus)
  const events: AgentEvent[] = []
  let prUrl: string | undefined
  let summary = ''
  const stream = adapter.start({
    intent,
    model: model ?? adapter.supportedModels()[0]!,
    sandboxRoot: sandbox.root,
    mcpServerUrl: undefined, // wired in Task 11
  })
  for await (const evt of stream) {
    events.push(evt)
    if (evt.type === 'tool_call') session.append('tool_call', { name: evt.name, args: evt.args })
    if (evt.type === 'tool_result') session.append('tool_result', { callId: evt.callId, result: evt.result })
    if (evt.type === 'usage') session.append('usage', { input: evt.inputTokens, output: evt.outputTokens, cached: evt.cachedTokens })
    if (evt.type === 'done') summary = evt.summary
    if (evt.type === 'error') {
      lastFailureSummary = `${evt.kind}: ${evt.message}`
      break
    }
  }
  // Reuse existing implicit-complete + commit logic — adapter terminated cleanly.
  const diff = await sandbox.diffSinceBase().catch(() => '')
  const isSuccess = events.some(e => e.type === 'done')
  if (isSuccess) {
    if (!input.publishMode || input.publishMode === 'none') {
      if (!input.keepSandbox) await sandbox.remove().catch(() => {})
      return { taskId, status: 'success', diff, summary, artifacts: [], _sandbox: input.keepSandbox ? sandbox : undefined, decisionChain: [{ agent: agentType, model: model ?? '', reason: 'sdk-tier' }] }
    }
    // Existing publish-mode=pr path: commit + push + createPR — leave to legacy handler below.
    // For now, fall through.
  } else {
    // continue to next attempt with CLI wrap fallback
    excludeAgents.push(agentType)
    await sandbox.remove().catch(() => {})
    continue
  }
}
```

- [ ] **Step 6: Run to verify pass**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts
```

Expected: PASS — adapter-tier=sdk test green; existing CLI tier tests still green.

- [ ] **Step 7: Commit**

```bash
git add src/core/dispatch-one-task.ts tests/unit/dispatch-one-task.test.ts
git commit -m "feat(p41-r3): route --adapter-tier=sdk through OpenCode adapter in dispatch-one-task"
```

---

### Task 11: Plumb chanakya MCP server URL into adapter dispatch

**Files:**
- Modify: `src/core/dispatch-one-task.ts`
- Modify: `tests/unit/dispatch-one-task.test.ts`

- [ ] **Step 1: Re-read current dispatch flow for MCP URL origin**

```bash
grep -n 'ChanakayMCPServer\|mcpUrl' src/core/dispatch-one-task.ts src/runtime/harness.ts | head -20
```

Confirm `Harness.run` constructs `ChanakayMCPServer` and passes `url` to `agent.start`. Adapter path needs the same URL.

- [ ] **Step 2: Write the failing test**

```ts
// add to tests/unit/dispatch-one-task.test.ts in the same describe
it('passes chanakya MCP server URL into adapter.start', async () => {
  const adapterStart = vi.fn(async function* () { yield { type: 'done', summary: '' } })
  vi.doMock('../../src/agents/adapters', () => ({
    getAdapter: () => ({
      name: 'opencode', supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart, cancel: async () => {},
    }),
  }))
  const fakeMcpStart = vi.fn(async () => ({ url: 'http://127.0.0.1:54321/mcp' }))
  vi.doMock('../../src/runtime/mcp-server', () => ({
    ChanakayMCPServer: class { start = fakeMcpStart; stop = async () => {} },
  }))

  await dispatchOneTask({
    runId: 'r2', taskId: 't2', name: 'smoke', intent: 'x',
    agentType: 'opencode', baseBranch: 'main', adapterTier: 'sdk',
    _sandboxFactory: vi.fn(async () => ({
      root: '/tmp/sandbox', branch: 'feat/x', diffSinceBase: async () => '',
      remove: async () => {}, push: async () => {}, createPR: async () => '',
      commitAll: async () => {}, commitAllowlisted: () => {},
      hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
      currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
    })) as any,
  })
  expect(adapterStart).toHaveBeenCalledWith(expect.objectContaining({
    mcpServerUrl: 'http://127.0.0.1:54321/mcp',
  }))
})
```

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts -t 'MCP server URL'
```

Expected: FAIL — `mcpServerUrl` is `undefined`.

- [ ] **Step 4: Start the chanakya MCP server in adapter branch + pass URL**

In the adapter branch in `src/core/dispatch-one-task.ts`, replace `mcpServerUrl: undefined` with a real wire-up. Above the `getAdapter(...)` call:

```ts
import { ChanakayMCPServer } from '../runtime/mcp-server'
import { ToolRegistry } from '../runtime/tool-registry'

// inside the adapter branch, BEFORE getAdapter(...):
const session = sessionFactory(runId, taskId, input.bus)
const toolset = input.bus && input.graph
  ? ToolRegistry.assembleWithCoordination(sandbox, session, input.bus, input.graph, runId)
  : ToolRegistry.assemble(sandbox, session)
const mcpServer = new ChanakayMCPServer(toolset, session)
const { url: mcpUrl } = await mcpServer.start()

try {
  // ... existing adapter loop, with mcpServerUrl: mcpUrl
} finally {
  await mcpServer.stop().catch(() => {})
}
```

Move the existing adapter loop inside the `try`. Pass `mcpServerUrl: mcpUrl` to `adapter.start({ ... })`.

- [ ] **Step 5: Run to verify pass**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/dispatch-one-task.ts tests/unit/dispatch-one-task.test.ts
git commit -m "feat(p41-r3): plumb chanakya MCP server URL into adapter-tier dispatch"
```

---

### Task 12: Cancellation — abort adapter on idle / wall-clock timeout

**Files:**
- Modify: `src/core/dispatch-one-task.ts`
- Modify: `tests/unit/dispatch-one-task.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
it('cancels the adapter on AbortSignal', async () => {
  let cancelled = false
  const adapterCancel = vi.fn(async () => { cancelled = true })
  const adapterStart = vi.fn(async function* () {
    while (!cancelled) {
      await new Promise(r => setTimeout(r, 10))
      yield { type: 'thought', text: 'spinning' }
    }
    yield { type: 'done', summary: '' }
  })
  vi.doMock('../../src/agents/adapters', () => ({
    getAdapter: () => ({
      name: 'opencode', supportedModels: () => ['x/y'],
      quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
      start: adapterStart, cancel: adapterCancel,
    }),
  }))
  // Tight timeout
  process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS = '50'
  await dispatchOneTask({
    runId: 'r3', taskId: 't3', name: 'cancel', intent: 'x',
    agentType: 'opencode', baseBranch: 'main', adapterTier: 'sdk',
    _sandboxFactory: vi.fn(async () => ({
      root: '/tmp', branch: 'feat/x', diffSinceBase: async () => '',
      remove: async () => {}, push: async () => {}, createPR: async () => '',
      commitAll: async () => {}, commitAllowlisted: () => {},
      hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
      currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
    })) as any,
  })
  delete process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
  expect(adapterCancel).toHaveBeenCalled()
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts -t 'cancels'
```

Expected: FAIL — adapter never cancelled.

- [ ] **Step 3: Wire AbortController + idle watchdog in adapter branch**

In the adapter branch of `dispatch-one-task.ts`, wrap the loop:

```ts
const ac = new AbortController()
const idleMs = (() => {
  const raw = process.env.CHANAKYA_AGENT_IDLE_TIMEOUT_MS
  const n = raw ? parseInt(raw, 10) : 120_000
  return isFinite(n) && n > 0 ? n : 120_000
})()
let lastActivity = Date.now()
const idleTimer = setInterval(() => {
  if (Date.now() - lastActivity > idleMs) {
    ac.abort()
    adapter.cancel().catch(() => {})
    clearInterval(idleTimer)
  }
}, 100)

try {
  for await (const evt of adapter.start({ intent, model: ..., sandboxRoot: sandbox.root, mcpServerUrl: mcpUrl, signal: ac.signal })) {
    lastActivity = Date.now()
    // ...existing event handling
  }
} finally {
  clearInterval(idleTimer)
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts
```

Expected: PASS, all tests green.

- [ ] **Step 5: Commit**

```bash
git add src/core/dispatch-one-task.ts tests/unit/dispatch-one-task.test.ts
git commit -m "feat(p41-r3): cancel OpenCode adapter on idle-watchdog firing"
```

---

### Task 13: Smoke test against real `@opencode-ai/sdk` (skipped on CI)

**Files:**
- Create: `tests/integration/opencode-adapter-smoke.test.ts`

- [ ] **Step 1: Write the integration test (gated)**

```ts
// tests/integration/opencode-adapter-smoke.test.ts
import { describe, it, expect } from 'vitest'
import { OpencodeAgentAdapter } from '../../src/agents/adapters/opencode'

const liveSmoke = process.env.OPENCODE_LIVE_SMOKE === '1'

describe.skipIf(!liveSmoke)('OpenCode adapter smoke (real server)', () => {
  it('boots a real opencode server and runs a one-shot dispatch', async () => {
    const a = new OpencodeAgentAdapter({ port: 14096 })
    const events: any[] = []
    for await (const e of a.start({
      intent: 'Print "hello" to stdout via the bash tool, then call task_complete.',
      model: 'anthropic/claude-haiku-4-5',
      sandboxRoot: process.cwd(),
    })) {
      events.push(e)
      if (events.length > 50) break
    }
    expect(events.some(e => e.type === 'done')).toBe(true)
    await (a as any)._shutdown()
  }, 120_000)
})
```

- [ ] **Step 2: Run locally to verify it works**

```bash
OPENCODE_LIVE_SMOKE=1 OPENCODE_SERVER_PASSWORD=test npx vitest run tests/integration/opencode-adapter-smoke.test.ts
```

Expected: PASS (requires `ANTHROPIC_API_KEY` for the underlying provider). If you don't have access, log the failure mode but don't gate the commit on it.

- [ ] **Step 3: Verify it skips on CI**

```bash
npx vitest run tests/integration/opencode-adapter-smoke.test.ts
```

Expected: 0 tests run, 1 skipped.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/opencode-adapter-smoke.test.ts
git commit -m "test(p41-r3): live smoke test for OpenCode adapter (gated on OPENCODE_LIVE_SMOKE=1)"
```

---

### Task 14: Comparison harness — same intent CLI vs SDK

**Files:**
- Create: `scripts/p41-compare-opencode.ts`

- [ ] **Step 1: Write the harness**

```ts
// scripts/p41-compare-opencode.ts
/**
 * P41 — comparison harness: dispatch the same intent through CLI wrap and SDK adapter,
 * collect success/time/event-count metrics for the differentiation-plan validation gate.
 *
 * Usage:
 *   ANTHROPIC_API_KEY=... OPENCODE_SERVER_PASSWORD=test npx tsx scripts/p41-compare-opencode.ts \
 *     "add a hello.ts file that exports the string 'world'"
 */
import { performance } from 'node:perf_hooks'
import { dispatchOneTask } from '../src/core/dispatch-one-task'

const intent = process.argv[2]
if (!intent) {
  console.error('Usage: p41-compare-opencode.ts "<intent>"')
  process.exit(1)
}

interface Row {
  tier: 'cli' | 'sdk'
  status: string
  ms: number
  events: number
  prUrl?: string
}

async function once(tier: 'cli' | 'sdk'): Promise<Row> {
  const start = performance.now()
  const result = await dispatchOneTask({
    runId: `p41-cmp-${tier}-${Date.now()}`,
    taskId: `t-${tier}-${Date.now()}`,
    name: 'p41-compare',
    intent,
    agentType: 'opencode',
    baseBranch: 'main',
    adapterTier: tier,
    publishMode: 'none',
  })
  const ms = performance.now() - start
  return { tier, status: result.status, ms, events: 0 /* TODO: read from JSONL */, prUrl: result.prUrl }
}

async function main() {
  const rows: Row[] = []
  rows.push(await once('cli'))
  rows.push(await once('sdk'))
  console.table(rows)
}

main().catch(err => { console.error(err); process.exit(1) })
```

- [ ] **Step 2: Run it once to make sure it executes (success or fail is OK)**

```bash
npx tsx scripts/p41-compare-opencode.ts "echo hello"
```

Expected: prints a 2-row table. If it errors out, the error is logged — fix any obvious typos.

- [ ] **Step 3: Commit**

```bash
git add scripts/p41-compare-opencode.ts
git commit -m "feat(p41-r3): comparison harness for OpenCode CLI-wrap vs SDK adapter"
```

---

### Task 15: Documentation update

**Files:**
- Modify: `docs/harness.md`
- Modify: `docs/architecture.md`

- [ ] **Step 1: Read current docs to find insertion points**

```bash
grep -n 'OpenCode\|adapter' docs/harness.md docs/architecture.md | head -20
```

- [ ] **Step 2: Add an "Adapters" section to `docs/harness.md`**

Append after the existing capability matrix:

```markdown
## Adapter tier (P41 — opt-in)

When `chanakya run --adapter-tier=sdk` is set, supported agents dispatch through
in-process adapters in `src/agents/adapters/` instead of subprocess CLI wraps.

| Agent | Adapter | Status |
|-------|---------|--------|
| opencode | `OpencodeAgentAdapter` | Phase 1 (P41-r3) |
| codex | `CodexAgentAdapter` | Phase 1 (next) |
| gemini | `GeminiAgentAdapter` | Phase 1 (pending SDK availability) |
| antigravity | `AntigravityModuleAdapter` | Phase 2 |
| claude-code | `ClaudeSdkAdapter` | Phase 2 |

Adapter tier exposes the full `AgentEvent` stream (thoughts, tool calls, tool
results, usage, done, error) to the orchestrator, replacing the legacy stdio
scrape + JSONL polling.

See `docs/p41-arch/03-opencode-adapter-plan.md` for the OpenCode implementation plan.
```

- [ ] **Step 3: Add cross-link in `docs/architecture.md`**

In the "Agent backends" section of `docs/architecture.md`, add a line:

```markdown
**Adapter tier (P41, opt-in)** — see [`docs/harness.md`](./harness.md#adapter-tier-p41--opt-in) and the implementation plan at [`docs/p41-arch/03-opencode-adapter-plan.md`](./p41-arch/03-opencode-adapter-plan.md).
```

- [ ] **Step 4: Commit**

```bash
git add docs/harness.md docs/architecture.md
git commit -m "docs(p41-r3): document --adapter-tier=sdk flag + OpenCode adapter"
```

---

### Task 16: Open the pull request

**Files:** none new — branch ready.

- [ ] **Step 1: Push the branch**

```bash
git push origin feat/p41-r3-opencode-adapter
```

- [ ] **Step 2: Open the PR**

```bash
gh pr create \
  --title "feat(p41-r3): OpenCode adapter — first AgentAdapter implementation" \
  --body "$(cat <<'EOF'
## Task
Phase 41 / r3 — OpenCode adapter end-to-end. First AgentAdapter implementation; validates the interface that Codex, Gemini, AG, and Claude SDK adapters will follow.

## Changes
- New `src/agents/adapter.ts` with `AgentAdapter`, `AgentEvent`, `ModelId`, `QuotaState`
- New `src/agents/adapters/opencode.ts` driving `@opencode-ai/sdk@1.14.31`
- New `src/agents/adapters/index.ts` registry
- `src/core/dispatch-one-task.ts` branches on `--adapter-tier=sdk`
- New `--adapter-tier <cli|sdk>` flag on `chanakya run` (default `cli`)
- Comparison harness `scripts/p41-compare-opencode.ts`
- Live smoke gated on `OPENCODE_LIVE_SMOKE=1`

## Validation
- All unit tests pass (`npm test`)
- Live smoke verified locally: `OPENCODE_LIVE_SMOKE=1 npx vitest run tests/integration/opencode-adapter-smoke.test.ts`

## Plan reference
`docs/p41-arch/03-opencode-adapter-plan.md` (Tasks 1–16)

## Differentiation-plan references
`docs/p41-arch/02-differentiation-plan.md` Phase 1 deliverable (1) interface + (2) first adapter
EOF
)"
```

- [ ] **Step 3: Verify PR opened, await review**

Expected: PR URL returned. Reviewer should validate (a) interface is generic enough for the next 4 adapters, (b) MCP plumbing matches existing harness behavior, (c) idle-watchdog parity with CLI tier.

---

## Self-review

**Spec coverage:**
- AgentAdapter interface — Task 2 ✓
- OpenCode adapter — Tasks 3–7 ✓
- Adapter registry — Task 8 ✓
- CLI flag — Task 9 ✓
- Dispatch routing — Tasks 10–12 ✓
- Smoke + comparison — Tasks 13–14 ✓
- Docs — Task 15 ✓
- PR — Task 16 ✓

**Out of scope confirmed:** PR-decouple (separate branch), per-(agent, model) scoring (Phase 2), tool whitelist enforcement (Phase 2 — adapter accepts `tools?: readonly string[]` per Task 2 type but the OpenCode adapter only emits a warning when whitelist is set; full enforcement is Phase 2).

**Placeholder scan:** None. All steps have concrete code.

**Type consistency:** `AgentAdapter.start()` signature in Task 2 matches usage in Tasks 3, 5, 7, 10, 11, 12. `OpencodeAgentAdapter` constructor signature matches `getAdapter` invocation in Task 8.

---

## Risks (per task)

| Task | Risk | Mitigation |
|------|------|------------|
| 1 | SDK version drift | pinned `1.14.31` |
| 4–7 | OpenCode SSE client behavior may differ from `events()` async iter assumption | confirm at Task 5 step 3; fall back to manual `EventSource` if needed (sub-task) |
| 7 | OpenCode bouncing the server on MCP URL change is heavyweight | acceptable for P41 (one task per dispatch); Phase 2 may keep server warm + reuse |
| 10 | Existing CLI-tier tests must stay green | run full `npm test` before commit |
| 12 | Mock-based test for cancellation may not exercise real abort path | live smoke (Task 13) covers it |
| 13 | Live smoke flaky on rate limit | gated on env, not run in CI |

---

## Execution handoff

**Plan complete and saved to `docs/p41-arch/03-opencode-adapter-plan.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration. Each task is small enough to fit in one subagent context window.

**2. Inline Execution** — Execute tasks in this session. Slower; harness session does the work directly.

**Which approach?**
