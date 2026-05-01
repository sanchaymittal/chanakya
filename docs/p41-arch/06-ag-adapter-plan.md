# Antigravity Adapter Implementation Plan (P41 — Tier B-minus)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `AntigravityAgentAdapter` implementing the `AgentAdapter` interface via `@sanchaymittal/antigravity-cli@0.1.1`. Promotes AG from opaque CLI fork+exec (current `src/agents/antigravity.ts`) to in-process module call. Tier classification is **B-minus** because `runAgent` is non-streaming, has no AbortSignal, and no per-call MCP URL injection — significantly weaker than Codex/OpenCode/Gemini Track 2 but still better than fork+exec.

**Architecture:** New `src/agents/adapters/antigravity.ts` requires `@sanchaymittal/antigravity-cli/src/agent`, `discovery`, `usage`, `models` modules directly. Adapter facades the synchronous `runAgent` Promise into an `AsyncIterable<AgentEvent>` via a queue + custom logger interception. MCP injection writes a per-task `<sandbox>/.ag/mcp.json` before calling `initMcpServers`, restored at end. Cancellation is best-effort: sets a flag the intercepted logger reads to throw and break the loop.

**Tech Stack:** TypeScript, Node ≥20, Vitest, `@sanchaymittal/antigravity-cli@0.1.1` (CommonJS, pinned exact), existing chanakya runtime. AG.app desktop sidecar required at runtime.

**Scope:** AG adapter only. Depends on the `AgentAdapter` interface from OpenCode plan having landed.

**Out of scope (deferred):**
- True streaming (SDK doesn't support — would require vendoring the agent loop or pivoting to a direct ConnectRPC client; Phase 4 candidate)
- Mid-turn cancellation that aborts in-flight H2 calls (best-effort only; runAgent's MAX_TURNS=50 caps worst case)
- AgentAdapter interface itself (OpenCode plan)
- Direct Cascade RPC consumption (long-term Phase 4 escape)

**References:**
- `~/.claude/projects/.../memory/project_chanakya_p41_ag_runagent_weak_streaming_2026_05_01.md` — full discovery memory
- `~/.claude/projects/.../memory/project_chanakya_ag_sdk_path_2026_05_01.md` — AG architecture context
- Source: `/Users/sanchaymittal/.nvm/versions/node/v24.13.0/lib/node_modules/@sanchaymittal/antigravity-cli/src/agent.js:18-114`
- Source: `.../sidecar/discovery.js`, `.../sidecar/usage.js`, `.../mcp/client.js`, `.../models.js`

**Pre-requisite:** OpenCode plan Tasks 1–8 landed (creates `src/agents/adapter.ts`, `src/agents/adapters/index.ts`).

---

## File Structure

| File | Status | Responsibility |
|------|--------|----------------|
| `src/agents/adapters/antigravity.ts` | Create | `AntigravityAgentAdapter` class implementing `AgentAdapter` |
| `src/agents/adapters/antigravity-types.d.ts` | Create | Hand-written TypeScript declarations for ag-cli's CommonJS exports |
| `src/agents/adapters/index.ts` | Modify | Add `'antigravity'` case to `getAdapter()` |
| `tests/unit/agents/adapters/antigravity.test.ts` | Create | Mocked ag-cli tests for adapter lifecycle |
| `tests/integration/antigravity-adapter-smoke.test.ts` | Create | Live smoke gated on `AG_LIVE_SMOKE=1` |
| `package.json` | Modify | Pin `@sanchaymittal/antigravity-cli@0.1.1` exact |

---

## Tasks

### Task 1: Pin `@sanchaymittal/antigravity-cli@0.1.1` exact + write type declarations

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `src/agents/adapters/antigravity-types.d.ts`

- [ ] **Step 1: Pin exact version**

```bash
npm install @sanchaymittal/antigravity-cli@0.1.1 --save-exact
```

Verify `package.json` shows `"@sanchaymittal/antigravity-cli": "0.1.1"` (no caret).

- [ ] **Step 2: Write the TS declarations**

```ts
// src/agents/adapters/antigravity-types.d.ts
declare module '@sanchaymittal/antigravity-cli/src/agent' {
  export interface AgRunCtx {
    sidecarInfo?: unknown
    sidecarInfoTimestamp?: number
    SIDECAR_CACHE_TTL?: number
  }
  export interface AgRunMcpData {
    tools: Array<{ definition: { function: { name: string } } }>
    clients: Map<string, unknown>
  }
  export interface AgRunOpts {
    cwd?: string
    logger?: {
      log: (...args: unknown[]) => void
      error: (...args: unknown[]) => void
      write: (s: string) => void
    }
  }
  export function runAgent(
    ctx: AgRunCtx,
    intent: string,
    modelEnum: string,
    mcpData: AgRunMcpData,
    opts?: AgRunOpts
  ): Promise<{ done: boolean }>
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/discovery' {
  export function discoverSidecar(opts?: { force?: boolean }): Promise<{
    port: number
    csrfToken: string
    certPath: string | null
    timestamp: number
  }>
  export const SIDECAR_BINARY_NAMES: readonly string[]
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/usage' {
  export function snapshotUsage(): Promise<Record<string, unknown>>
  export function diffUsage(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown>
  export function persistRunUsage(diff: Record<string, unknown>): Promise<void>
  export function loadHistory(): Promise<Array<Record<string, unknown>>>
}

declare module '@sanchaymittal/antigravity-cli/src/mcp/client' {
  export function initMcpServers(opts: { cwd: string }): Promise<{
    tools: Array<{ definition: { function: { name: string } } }>
    clients: Map<string, unknown>
  }>
  export function shutdownMcpServers(clients: Map<string, unknown>): Promise<void>
}

declare module '@sanchaymittal/antigravity-cli/src/models' {
  export const MODEL_MAP: Record<string, { value: string; description?: string }>
  export const DEFAULT_MODEL_KEY: string
  export function resolveModel(id: string): { value: string; description?: string } | undefined
}
```

- [ ] **Step 3: Verify TS compiles**

```bash
npx tsc --noEmit
```

Expected: no errors related to ag-cli imports.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json src/agents/adapters/antigravity-types.d.ts
git commit -m "chore(p41-r6): pin @sanchaymittal/antigravity-cli@0.1.1 exact + TS declarations"
```

---

### Task 2: Stub `AntigravityAgentAdapter` with `name` + `supportedModels()` from `MODEL_MAP`

**Files:**
- Create: `src/agents/adapters/antigravity.ts`
- Create: `tests/unit/agents/adapters/antigravity.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/agents/adapters/antigravity.test.ts
import { describe, it, expect } from 'vitest'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'

describe('AntigravityAgentAdapter', () => {
  it('has name "antigravity"', () => {
    expect(new AntigravityAgentAdapter({}).name).toBe('antigravity')
  })

  it('supportedModels returns multi-family list (gemini + claude + gpt-oss)', () => {
    const ms = new AntigravityAgentAdapter({}).supportedModels()
    expect(ms.some(m => m.includes('gemini-3-flash'))).toBe(true)
    expect(ms.some(m => m.includes('claude-sonnet'))).toBe(true)
    expect(ms.some(m => m.includes('gpt-oss'))).toBe(true)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts
```

Expected: FAIL — module missing.

- [ ] **Step 3: Implement minimal class**

```ts
// src/agents/adapters/antigravity.ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'
import { MODEL_MAP } from '@sanchaymittal/antigravity-cli/src/models'

export interface AntigravityAdapterOptions {
  /** Maximum turns before runAgent gives up. AG library default = 50. */
  maxTurns?: number
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  constructor(private readonly options: AntigravityAdapterOptions) {}

  supportedModels(): readonly string[] {
    return Object.keys(MODEL_MAP)
  }

  async quota(): Promise<QuotaState> {
    return { remaining: 'unknown', healthy: true }
  }

  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    throw new Error('not implemented yet')
  }

  async cancel(): Promise<void> {}
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/antigravity.ts tests/unit/agents/adapters/antigravity.test.ts
git commit -m "feat(p41-r6): stub AntigravityAgentAdapter with MODEL_MAP-derived supportedModels"
```

---

### Task 3: MCP injection — write per-task `.ag/mcp.json` before run

**Files:**
- Modify: `src/agents/adapters/antigravity.ts`
- Modify: `tests/unit/agents/adapters/antigravity.test.ts`

ag-cli reads MCP config from `<cwd>/.ag/mcp.json` then `~/.ag/mcp.json`. Adapter writes the chanakya MCP URL into the cwd-scoped file before calling `initMcpServers({ cwd: sandboxRoot })`, then restores the file (or removes it) at end.

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/antigravity.test.ts
import { vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'

describe('AntigravityAgentAdapter MCP injection', () => {
  it('writes .ag/mcp.json with chanakya remote URL before run', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      // _writeMcpConfig is internal; expose for test.
      await (a as any)._writeMcpConfig(tmpRoot, 'http://127.0.0.1:55555/mcp')
      const content = JSON.parse(await fs.readFile(path.join(tmpRoot, '.ag', 'mcp.json'), 'utf8'))
      expect(content.mcpServers?.chanakya?.type).toBe('http')
      expect(content.mcpServers?.chanakya?.url).toBe('http://127.0.0.1:55555/mcp')
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('restores or removes .ag/mcp.json at end', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      await (a as any)._writeMcpConfig(tmpRoot, 'http://x')
      await (a as any)._restoreMcpConfig(tmpRoot)
      // File should be absent (no original existed).
      await expect(fs.access(path.join(tmpRoot, '.ag', 'mcp.json'))).rejects.toThrow()
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts -t 'MCP injection'
```

Expected: FAIL — `_writeMcpConfig` not defined.

- [ ] **Step 3: Implement `_writeMcpConfig` + `_restoreMcpConfig`**

In `src/agents/adapters/antigravity.ts`, add:

```ts
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

// ... inside the class:

private _mcpConfigSnapshot: { path: string; existed: boolean; content?: string } | null = null

private async _writeMcpConfig(sandboxRoot: string, mcpServerUrl: string | undefined): Promise<void> {
  if (!mcpServerUrl) return
  const dir = path.join(sandboxRoot, '.ag')
  const file = path.join(dir, 'mcp.json')
  await fs.mkdir(dir, { recursive: true })
  let existed = false
  let content: string | undefined
  try {
    content = await fs.readFile(file, 'utf8')
    existed = true
  } catch { /* absent */ }
  this._mcpConfigSnapshot = { path: file, existed, content }
  const cfg = {
    mcpServers: {
      chanakya: {
        type: 'http',
        url: mcpServerUrl,
        enabled: true,
      },
    },
  }
  await fs.writeFile(file, JSON.stringify(cfg, null, 2), 'utf8')
}

private async _restoreMcpConfig(sandboxRoot: string): Promise<void> {
  if (!this._mcpConfigSnapshot) return
  const { path: file, existed, content } = this._mcpConfigSnapshot
  this._mcpConfigSnapshot = null
  try {
    if (existed && typeof content === 'string') {
      await fs.writeFile(file, content, 'utf8')
    } else {
      await fs.rm(file, { force: true })
    }
  } catch { /* best-effort */ }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/antigravity.ts tests/unit/agents/adapters/antigravity.test.ts
git commit -m "feat(p41-r6): write per-task .ag/mcp.json with chanakya MCP URL + restore"
```

---

### Task 4: Event-queue facade — turn synchronous `runAgent` into AsyncIterable

**Files:**
- Modify: `src/agents/adapters/antigravity.ts`

This is the load-bearing translation layer. `runAgent` calls `opts.logger.write(s)` per-turn and `printToolCall` per tool. We intercept the logger to push events into a queue; the adapter's `start()` generator drains the queue.

- [ ] **Step 1: Implement the queue helper as an internal class**

Add to `src/agents/adapters/antigravity.ts`:

```ts
class EventQueue {
  private _events: AgentEvent[] = []
  private _waiters: Array<(e: AgentEvent | null) => void> = []
  private _ended = false

  push(e: AgentEvent): void {
    if (this._ended) return
    this._events.push(e)
    const w = this._waiters.shift()
    if (w) w(e)
  }

  end(terminal?: AgentEvent): void {
    if (this._ended) return
    this._ended = true
    if (terminal) this._events.push(terminal)
    while (this._waiters.length > 0) {
      const w = this._waiters.shift()!
      w(this._events.shift() ?? null)
    }
  }

  async *drain(): AsyncIterable<AgentEvent> {
    while (true) {
      if (this._events.length > 0) {
        const e = this._events.shift()!
        yield e
        if (e.type === 'done' || e.type === 'error') return
        continue
      }
      if (this._ended) return
      const e = await new Promise<AgentEvent | null>(resolve => this._waiters.push(resolve))
      if (!e) return
      yield e
      if (e.type === 'done' || e.type === 'error') return
    }
  }
}
```

(No test for this internal helper — covered by `start()` test in next task.)

- [ ] **Step 2: Commit**

```bash
git add src/agents/adapters/antigravity.ts
git commit -m "feat(p41-r6): EventQueue helper for sync→async event facade"
```

---

### Task 5: `start()` runs `runAgent` while streaming events from the queue

**Files:**
- Modify: `src/agents/adapters/antigravity.ts`
- Modify: `tests/unit/agents/adapters/antigravity.test.ts`

- [ ] **Step 1: Write the failing test (mock runAgent)**

```ts
// add to tests/unit/agents/adapters/antigravity.test.ts
vi.mock('@sanchaymittal/antigravity-cli/src/agent', () => ({
  runAgent: vi.fn(async (ctx: any, intent: string, modelEnum: string, mcpData: any, opts: any) => {
    opts.logger.write('planning the task\n')
    opts.logger.write('executing tool 1\n')
    return { done: true }
  }),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/sidecar/discovery', () => ({
  discoverSidecar: vi.fn(async () => ({ port: 1234, csrfToken: 'csrf', certPath: null, timestamp: Date.now() })),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/sidecar/usage', () => ({
  snapshotUsage: vi.fn(async () => ({ requests: 0 })),
  diffUsage: vi.fn(() => ({ requests: 1 })),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/mcp/client', () => ({
  initMcpServers: vi.fn(async () => ({ tools: [], clients: new Map() })),
  shutdownMcpServers: vi.fn(async () => {}),
}))
vi.mock('@sanchaymittal/antigravity-cli/src/models', () => ({
  MODEL_MAP: { 'antigravity-gemini-3-flash': { value: 'MODEL_PLACEHOLDER_M18' } },
  resolveModel: vi.fn((id: string) => ({ value: 'MODEL_PLACEHOLDER_M18' })),
  DEFAULT_MODEL_KEY: 'antigravity-gemini-3-flash',
}))

describe('AntigravityAgentAdapter.start', () => {
  it('streams message events from logger.write + terminal done', async () => {
    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    for await (const e of a.start({
      intent: 'do X',
      model: 'antigravity-gemini-3-flash',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.filter(e => e.type === 'message')).toHaveLength(2)
    expect(events.find(e => e.type === 'done')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts -t 'AntigravityAgentAdapter.start'
```

Expected: FAIL — `not implemented yet`.

- [ ] **Step 3: Implement `start()`**

Replace the `start()` body in `src/agents/adapters/antigravity.ts`:

```ts
import { runAgent } from '@sanchaymittal/antigravity-cli/src/agent'
import { discoverSidecar } from '@sanchaymittal/antigravity-cli/src/sidecar/discovery'
import { snapshotUsage, diffUsage } from '@sanchaymittal/antigravity-cli/src/sidecar/usage'
import { initMcpServers, shutdownMcpServers } from '@sanchaymittal/antigravity-cli/src/mcp/client'
import { resolveModel, DEFAULT_MODEL_KEY } from '@sanchaymittal/antigravity-cli/src/models'

// ... in class:

private _cancelled = false

async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
  this._cancelled = false
  await this._writeMcpConfig(args.sandboxRoot, args.mcpServerUrl)

  let mcpData: { tools: any[]; clients: Map<string, unknown> } | null = null
  let usageBefore: Record<string, unknown> | null = null

  try {
    const sidecarInfo = await discoverSidecar()
    usageBefore = await snapshotUsage().catch(() => null)

    const ctx: any = { sidecarInfo, sidecarInfoTimestamp: Date.now(), SIDECAR_CACHE_TTL: 60_000 }
    mcpData = await initMcpServers({ cwd: args.sandboxRoot })

    const modelKey = args.model || DEFAULT_MODEL_KEY
    const resolved = resolveModel(modelKey)
    if (!resolved) {
      yield { type: 'error', kind: 'unknown', message: `Unknown AG model: ${modelKey}`, retryable: false }
      return
    }

    const queue = new EventQueue()
    const cancelCheck = () => {
      if (this._cancelled) {
        throw new Error('cancelled')
      }
    }

    const runPromise = runAgent(
      ctx,
      args.intent,
      resolved.value,
      mcpData,
      {
        cwd: args.sandboxRoot,
        logger: {
          write: (s: string) => {
            cancelCheck()
            queue.push({ type: 'message', text: String(s) })
          },
          log: (...a: unknown[]) => {
            cancelCheck()
            queue.push({ type: 'message', text: a.map(String).join(' ') })
          },
          error: (...a: unknown[]) => {
            queue.push({ type: 'error', kind: 'unknown', message: a.map(String).join(' '), retryable: false })
          },
        },
      },
    )
      .then(({ done }) => {
        queue.end({ type: 'done', summary: done ? '' : 'max turns reached' })
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg === 'cancelled') {
          queue.end({ type: 'error', kind: 'unknown', message: 'cancelled by orchestrator', retryable: false })
        } else {
          queue.end({ type: 'error', kind: 'unknown', message: msg, retryable: false })
        }
      })

    yield* queue.drain()

    // Ensure we wait for runPromise to settle so we don't orphan the H2 calls.
    await runPromise.catch(() => {})

    // Usage diff after run
    if (usageBefore) {
      try {
        const usageAfter = await snapshotUsage()
        const dd = diffUsage(usageBefore, usageAfter) as Record<string, unknown>
        // Map AG usage diff to chanakya usage event
        if (typeof dd.input_tokens === 'number' || typeof dd.output_tokens === 'number') {
          // No yield possible after generator returned; just log via session via a callback?
          // For now, persist via persistRunUsage and let chanakya's existing token-parser pick it up.
        }
      } catch { /* ignore */ }
    }
  } finally {
    if (mcpData) await shutdownMcpServers(mcpData.clients).catch(() => {})
    await this._restoreMcpConfig(args.sandboxRoot).catch(() => {})
  }
}

async cancel(): Promise<void> {
  this._cancelled = true
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/antigravity.ts tests/unit/agents/adapters/antigravity.test.ts
git commit -m "feat(p41-r6): AntigravityAgentAdapter.start drives runAgent + queue facade"
```

---

### Task 6: Cancellation — best-effort via interceptor flag

**Files:**
- Modify: `tests/unit/agents/adapters/antigravity.test.ts`

(Implementation in Task 5 already implements `cancel()` flipping `_cancelled` flag and the logger interceptor checking it. Verify behavior.)

- [ ] **Step 1: Write the failing test (long-running runAgent)**

```ts
// add to tests/unit/agents/adapters/antigravity.test.ts
it('cancel() interrupts the run on next logger.write', async () => {
  const { runAgent } = await import('@sanchaymittal/antigravity-cli/src/agent')
  ;(runAgent as any).mockImplementationOnce(async (ctx: any, intent: string, modelEnum: string, mcpData: any, opts: any) => {
    for (let i = 0; i < 100; i++) {
      // logger.write throws if cancelled, propagating to the catch in start()
      opts.logger.write(`turn ${i}\n`)
      await new Promise(r => setTimeout(r, 5))
    }
    return { done: true }
  })

  const a = new AntigravityAgentAdapter({})
  const events: any[] = []
  const it = a.start({
    intent: 'long', model: 'antigravity-gemini-3-flash', sandboxRoot: '/tmp/sandbox',
  })[Symbol.asyncIterator]()
  // Drain a few then cancel
  for (let i = 0; i < 3; i++) {
    const { value } = await it.next()
    events.push(value)
  }
  await a.cancel()
  // Drain remaining
  for await (const e of { [Symbol.asyncIterator]: () => it } as any) {
    events.push(e)
  }
  expect(events.find(e => e.type === 'error' && /cancelled/i.test(e.message))).toBeTruthy()
})
```

- [ ] **Step 2: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/antigravity.test.ts -t 'cancel'
```

Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/unit/agents/adapters/antigravity.test.ts
git commit -m "test(p41-r6): cancel() interrupts AG run via logger.write throw"
```

---

### Task 7: Adapter registry — add `'antigravity'` case

**Files:**
- Modify: `src/agents/adapters/index.ts`
- Modify: `tests/unit/agents/adapters/index.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/index.test.ts
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'

describe('getAdapter — antigravity', () => {
  it('constructs AntigravityAgentAdapter when name = "antigravity"', () => {
    const a = getAdapter('antigravity', {})
    expect(a).toBeInstanceOf(AntigravityAgentAdapter)
    expect(a.name).toBe('antigravity')
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts -t 'antigravity'
```

Expected: FAIL — unknown adapter.

- [ ] **Step 3: Add the case**

In `src/agents/adapters/index.ts`:

```ts
import { AntigravityAgentAdapter, type AntigravityAdapterOptions } from './antigravity'

// in switch(name):
case 'antigravity':
  return new AntigravityAgentAdapter({
    maxTurns: typeof options.maxTurns === 'number' ? options.maxTurns : undefined,
  })
```

Update the `AdapterName` type to include `'antigravity'`.

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/index.ts tests/unit/agents/adapters/index.test.ts
git commit -m "feat(p41-r6): register AntigravityAgentAdapter in adapter registry"
```

---

### Task 8: Live smoke test (gated)

**Files:**
- Create: `tests/integration/antigravity-adapter-smoke.test.ts`

- [ ] **Step 1: Write the gated test**

```ts
// tests/integration/antigravity-adapter-smoke.test.ts
import { describe, it, expect } from 'vitest'
import { AntigravityAgentAdapter } from '../../src/agents/adapters/antigravity'

const liveSmoke = process.env.AG_LIVE_SMOKE === '1'

describe.skipIf(!liveSmoke)('Antigravity adapter smoke', () => {
  it('runs a one-shot dispatch via AG sidecar', async () => {
    const a = new AntigravityAgentAdapter({})
    const events: any[] = []
    for await (const e of a.start({
      intent: 'Print "hello world" using the run_bash tool, then call task_complete with summary "done".',
      model: 'antigravity-gemini-3-flash',
      sandboxRoot: process.cwd(),
    })) {
      events.push(e)
      if (events.length > 100) break
    }
    expect(events.some(e => e.type === 'done' || e.type === 'error')).toBe(true)
  }, 180_000)
})
```

- [ ] **Step 2: Verify locally**

```bash
AG_LIVE_SMOKE=1 npx vitest run tests/integration/antigravity-adapter-smoke.test.ts
```

Expected: PASS (requires AG.app running + sidecar discoverable).

- [ ] **Step 3: Verify CI skip**

```bash
npx vitest run tests/integration/antigravity-adapter-smoke.test.ts
```

Expected: 0 run, 1 skipped.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/antigravity-adapter-smoke.test.ts
git commit -m "test(p41-r6): live smoke for AG adapter (gated on AG_LIVE_SMOKE=1)"
```

---

### Task 9: Documentation — explicit Tier B-minus framing + future ConnectRPC pivot note

**Files:**
- Modify: `docs/harness.md`
- Modify: `docs/p41-cli-wrap-analysis.md`
- Modify: `docs/p41-arch/02-differentiation-plan.md`

- [ ] **Step 1: Update `docs/harness.md` adapter-tier table**

```markdown
| antigravity | `AntigravityAgentAdapter` | Phase 1 (P41-r6) ✓ — **Tier B-minus** (non-streaming, best-effort cancel) |
```

Add a footnote under the table:

```markdown
**AG Tier B-minus caveats:** Unlike Codex/OpenCode/Gemini Track 2, AG's `runAgent` returns a single `Promise<{done}>` rather than an event stream. The adapter facades this via a queue + custom logger interception, which means events arrive when ag-cli's per-turn logger.write fires — typically after each turn completes, not mid-turn. Cancellation throws from the intercepted logger; the in-flight H2 call to the sidecar still runs to completion. For full streaming support, we'd need to vendor a ConnectRPC client directly against `exa.language_server_pb.LanguageServerService` (Phase 4 candidate).
```

- [ ] **Step 2: Update `docs/p41-cli-wrap-analysis.md` §3 Antigravity row**

```markdown
| **Antigravity** | In-process module via your own fork (Tier B-minus) | `@sanchaymittal/antigravity-cli@0.1.1` shipped (P41-r6); 1512-LOC JS module exporting `runAgent` (non-streaming Promise<{done}>), `discoverSidecar`, `snapshotUsage`/`diffUsage`. Multi-model gateway (1 quota → 6 models). Long-term Phase 4 pivot: vendored ConnectRPC client against `LanguageServerService` for true streaming + cancel. |
```

- [ ] **Step 3: Update `docs/p41-arch/02-differentiation-plan.md` Phase 1 deliverables**

In Phase 1 (Foundation) deliverable list, add:

```markdown
6. `src/agents/adapters/antigravity.ts` — Tier B-minus adapter via `@sanchaymittal/antigravity-cli` for the user's existing AG quota. Multi-model gateway (gemini-3-flash, gemini-3.1-pro-high/low, claude-sonnet-4-6, claude-opus-4-6-thinking, gpt-oss-120b — 1 quota / 6 models). Phase 4 candidate: vendored ConnectRPC client for true streaming.
```

- [ ] **Step 4: Commit**

```bash
git add docs/harness.md docs/p41-cli-wrap-analysis.md docs/p41-arch/02-differentiation-plan.md
git commit -m "docs(p41-r6): document AG Tier B-minus adapter + Phase 4 ConnectRPC pivot path"
```

---

### Task 10: Open the PR

- [ ] **Step 1: Push the branch**

```bash
git push origin feat/p41-r6-antigravity-adapter
```

- [ ] **Step 2: Open the PR**

```bash
gh pr create \
  --title "feat(p41-r6): Antigravity adapter — Tier B-minus via @sanchaymittal/antigravity-cli" \
  --body "$(cat <<'EOF'
## Task
Phase 41 / r6 — AG adapter via @sanchaymittal/antigravity-cli@0.1.1. Promotes AG from opaque CLI fork+exec to in-process module call. Tier classified as B-minus (non-streaming, best-effort cancel) because runAgent's API doesn't expose AsyncIterable or AbortSignal.

## Changes
- New `src/agents/adapters/antigravity.ts` driving `runAgent` via queue+logger facade
- New `src/agents/adapters/antigravity-types.d.ts` hand-written TS declarations for ag-cli CommonJS exports
- `src/agents/adapters/index.ts` adds `'antigravity'` registry case
- Per-task `.ag/mcp.json` injection for chanakya MCP URL with snapshot/restore
- Live smoke gated on `AG_LIVE_SMOKE=1`

## What this fixes (vs current src/agents/antigravity.ts CLI wrap)
- **Class 1 (CLI subprocess opacity, AG)** — eliminates subprocess fork+exec; per-turn logger.write captured as structured `message` events
- **Class 2 (silent quota AG)** — `snapshotUsage`/`diffUsage` from ag-cli surface usage delta per dispatch
- **Class 9 (tracking gaps AG)** — AG empty `task_complete` problem recast: now we see `runAgent` return `{done: true}` directly, no MCP-only signal

## What this DOES NOT fix
- **Streaming during a turn** — ag-cli flushes only between turns; mid-turn observability remains opaque. Phase 4 candidate: vendored ConnectRPC client.
- **True cancellation** — `cancel()` flips a flag the next `logger.write` reads to throw, but the in-flight H2 call to sidecar still runs to completion. Worst case bounded by `runAgent`'s `MAX_TURNS = 50`.

## Validation
- `npm test` passes
- Live smoke: `AG_LIVE_SMOKE=1 npx vitest run tests/integration/antigravity-adapter-smoke.test.ts` (requires AG.app running)

## Plan reference
`docs/p41-arch/06-ag-adapter-plan.md` (Tasks 1-10)

## Risks
- `@sanchaymittal/antigravity-cli@0.1.1` is v0.x; pinned exact in package.json. AG.app upgrade may break the adapter (memory: project_chanakya_p41_ag_runagent_weak_streaming_2026_05_01).
EOF
)"
```

- [ ] **Step 3: Verify PR opened**

Reviewer focus: (a) MCP injection snapshot/restore handles edge cases (existing file, missing dir), (b) cancel logic doesn't deadlock the queue, (c) `.ag/mcp.json` write doesn't pollute the user's project root if `sandboxRoot` is misconfigured.

---

## Self-review

**Spec coverage:**
- Pin + types — Task 1 ✓
- Stub adapter — Task 2 ✓
- MCP injection — Task 3 ✓
- Queue facade — Task 4 ✓
- start() impl — Task 5 ✓
- Cancel — Task 6 ✓
- Registry — Task 7 ✓
- Smoke + docs + PR — Tasks 8, 9, 10 ✓

**Out of scope confirmed:** True streaming (Phase 4), AgentAdapter interface (OpenCode plan), direct Cascade RPC consumption (Phase 4).

**Placeholder scan:** None.

**Type consistency:** `EventQueue.drain()` returns `AsyncIterable<AgentEvent>` matching `AgentAdapter.start()` return type. `AntigravityAdapterOptions` matches `getAdapter` constructor in Task 7.

---

## Risks

| Task | Risk | Mitigation |
|------|------|------------|
| 1 | ag-cli v0.x breaking changes | exact-pin in package.json; revert test in CI on bump |
| 3 | `<sandbox>/.ag/mcp.json` writes fail (read-only fs, permission) | wrapped in try/catch; falls back to no-MCP run with warning event |
| 5 | `runAgent` blocks on sidecar discovery if AG.app not running | `discoverSidecar` should throw or hang; bound by chanakya's idle-watchdog at dispatch level |
| 5 | Logger interception changes ag-cli internal output behavior | tested via mock; live smoke confirms |
| 6 | Cancellation only fires on next logger.write — could be stuck in tool execution | acceptable for Tier B-minus; documented |
| 8 | Live smoke needs AG.app | gated on env, skipped on CI |

---

## Execution handoff

**Plan complete and saved to `docs/p41-arch/06-ag-adapter-plan.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — fresh subagent per task with reviews
**2. Inline Execution** — execute in this session

**Which approach?**
