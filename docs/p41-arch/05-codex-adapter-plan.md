# Codex Adapter Implementation Plan (P41)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `CodexAgentAdapter` implementing the `AgentAdapter` interface (defined in OpenCode plan) via `@openai/codex-sdk@0.128.0`. Same engine as the `codex` CLI; SDK is a thin spawner emitting typed `ThreadEvent` stream. Replaces today's stdio scrape with structured events.

**Architecture:** New `src/agents/adapters/codex.ts` instantiates `Codex` from `@openai/codex-sdk`, opens a `Thread` per dispatch, calls `runStreamed(intent, turnOptions)`, translates `ThreadEvent` (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`, `item.updated`, `item.completed`, `error`) into chanakya's `AgentEvent` union. Adapter registry (`src/agents/adapters/index.ts`, created in OpenCode plan Task 8) extended with a `'codex'` case.

**Tech Stack:** TypeScript, Node ≥18, Vitest, `@openai/codex-sdk@0.128.0`, `@openai/codex` (binary host), existing chanakya runtime.

**Scope:** Codex adapter only. Depends on the `AgentAdapter` interface from `docs/p41-arch/03-opencode-adapter-plan.md` Task 2 having landed.

**Out of scope (deferred):**
- `AgentAdapter` interface itself — built in OpenCode plan
- Per-(agent, model) tuple scoring — Phase 2
- ChatGPT Pro login flow integration — relies on user's existing `codex login`
- Tool whitelist enforcement at adapter layer — Codex SDK governs via `sandboxMode` + `approvalPolicy`, not tool whitelist; expose those instead

**References:**
- `docs/p41-arch/02-differentiation-plan.md` — phased differentiation plan; this is Phase 1 deliverable for Codex
- `docs/p41-arch/03-opencode-adapter-plan.md` — sibling plan, defines `AgentAdapter` interface
- `~/.claude/projects/.../memory/reference_coding_agent_sdk_landscape_2026_05.md` — SDK landscape
- Source: `openai/codex/sdk/typescript/src/codex.ts`, `thread.ts`, `events.ts`, `exec.ts`

**Pre-requisite:** OpenCode plan Tasks 1–8 landed (creates `src/agents/adapter.ts`, `src/agents/adapters/index.ts`, `--adapter-tier` flag, dispatch wiring).

---

## File Structure

| File | Status | Responsibility |
|------|--------|----------------|
| `src/agents/adapters/codex.ts` | Create | `CodexAgentAdapter` class implementing `AgentAdapter` |
| `src/agents/adapters/index.ts` | Modify | Add `'codex'` case to `getAdapter()` |
| `tests/unit/agents/adapters/codex.test.ts` | Create | Mocked SDK tests for adapter lifecycle + event translation |
| `tests/integration/codex-adapter-smoke.test.ts` | Create | Live smoke gated on `CODEX_LIVE_SMOKE=1` |
| `package.json` | Modify | Add `@openai/codex-sdk` + `@openai/codex` deps |

---

## Tasks

### Task 1: Install `@openai/codex-sdk` + `@openai/codex`

**Files:**
- Modify: `package.json`, `package-lock.json`

- [ ] **Step 1: Install both packages**

```bash
npm install @openai/codex-sdk@0.128.0 @openai/codex --save
```

`@openai/codex` is required because `@openai/codex-sdk` spawns the codex CLI binary and looks it up via `@openai/codex/package.json` (per `sdk/typescript/src/exec.ts:339-374`).

- [ ] **Step 2: Verify both import**

```bash
node -e "const {Codex} = require('@openai/codex-sdk'); console.log(typeof Codex);"
```

Expected: `function`. If anything else, install failed.

- [ ] **Step 3: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore(p41): add @openai/codex-sdk@0.128.0 + @openai/codex deps"
```

---

### Task 2: Stub `CodexAgentAdapter` with `name` + `supportedModels()`

**Files:**
- Create: `src/agents/adapters/codex.ts`
- Create: `tests/unit/agents/adapters/codex.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/agents/adapters/codex.test.ts
import { describe, it, expect } from 'vitest'
import { CodexAgentAdapter } from '../../../../src/agents/adapters/codex'

describe('CodexAgentAdapter', () => {
  it('has name "codex"', () => {
    expect(new CodexAgentAdapter({}).name).toBe('codex')
  })
  it('supports gpt-5 + gpt-4.1', () => {
    const ms = new CodexAgentAdapter({}).supportedModels()
    expect(ms).toContain('gpt-5')
    expect(ms).toContain('gpt-4.1')
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/codex.test.ts
```

Expected: FAIL — module missing.

- [ ] **Step 3: Implement minimal class**

```ts
// src/agents/adapters/codex.ts
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

export interface CodexAdapterOptions {
  /** OpenAI API key, injected as CODEX_API_KEY env on the spawned child. */
  apiKey?: string
  /** Override OpenAI base URL (e.g. for proxy). */
  baseUrl?: string
  /** Path to codex CLI binary, only needed when `@openai/codex` lookup fails. */
  codexPathOverride?: string
}

const DEFAULT_SUPPORTED_MODELS = ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o3'] as const

export class CodexAgentAdapter implements AgentAdapter {
  readonly name = 'codex' as const

  constructor(private readonly options: CodexAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> {
    // Codex CLI doesn't expose remaining-quota; treat as healthy unless auth fails at start.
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
npx vitest run tests/unit/agents/adapters/codex.test.ts
```

Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/codex.ts tests/unit/agents/adapters/codex.test.ts
git commit -m "feat(p41-r5): stub CodexAgentAdapter with name + supportedModels"
```

---

### Task 3: `start()` opens Thread + drives `runStreamed`

**Files:**
- Modify: `src/agents/adapters/codex.ts`
- Modify: `tests/unit/agents/adapters/codex.test.ts`

- [ ] **Step 1: Write the failing test (with SDK mock)**

```ts
// add to tests/unit/agents/adapters/codex.test.ts
import { vi } from 'vitest'

vi.mock('@openai/codex-sdk', () => {
  const events = (async function* () {
    yield { type: 'thread.started', thread_id: 'thr-1' }
    yield {
      type: 'item.completed',
      item: { type: 'agent_message', id: 'i1', text: 'hello' },
    }
    yield {
      type: 'turn.completed',
      usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 },
    }
  })()
  const thread = {
    runStreamed: vi.fn(async () => ({ events })),
    get id() { return 'thr-1' },
  }
  const codex = { startThread: vi.fn(() => thread) }
  return {
    Codex: vi.fn(() => codex),
    __mockThread: thread,
    __mockCodex: codex,
  }
})

describe('CodexAgentAdapter.start', () => {
  it('opens a thread and emits message + usage events', async () => {
    const a = new CodexAgentAdapter({ apiKey: 'sk-test' })
    const events: any[] = []
    for await (const e of a.start({
      intent: 'add hello.ts',
      model: 'gpt-5',
      sandboxRoot: '/tmp/sandbox',
    })) {
      events.push(e)
    }
    expect(events.some(e => e.type === 'message' && e.text === 'hello')).toBe(true)
    expect(events.some(e => e.type === 'usage' && e.inputTokens === 10)).toBe(true)
    expect(events.some(e => e.type === 'done')).toBe(true)
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/codex.test.ts -t 'opens a thread'
```

Expected: FAIL — `not implemented yet`.

- [ ] **Step 3: Implement `start()`**

In `src/agents/adapters/codex.ts`:

```ts
import { Codex, type Thread } from '@openai/codex-sdk'
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

export interface CodexAdapterOptions {
  apiKey?: string
  baseUrl?: string
  codexPathOverride?: string
  /** Sandbox mode passed to codex CLI: read-only / workspace-write / danger-full-access. Default workspace-write. */
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Approval policy: never / on-request / on-failure / untrusted. Default never. */
  approvalPolicy?: 'never' | 'on-request' | 'on-failure' | 'untrusted'
}

const DEFAULT_SUPPORTED_MODELS = ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o3'] as const

export class CodexAgentAdapter implements AgentAdapter {
  readonly name = 'codex' as const

  private _thread: Thread | null = null
  private _abort: AbortController | null = null

  constructor(private readonly options: CodexAdapterOptions) {}

  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }

  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    const codex = new Codex({
      apiKey: this.options.apiKey,
      baseUrl: this.options.baseUrl,
      codexPathOverride: this.options.codexPathOverride,
      // MCP injection via passthrough — chanakya MCP URL becomes a stdio MCP for now.
      // Codex CLI MCP type 'remote' is at the codex.toml layer; SDK passes config through.
      ...(args.mcpServerUrl
        ? {
            config: {
              mcp_servers: {
                chanakya: { command: ['curl', '-N', args.mcpServerUrl] },
              },
            },
          }
        : {}),
    })
    this._thread = codex.startThread({
      model: args.model,
      workingDirectory: args.sandboxRoot,
      skipGitRepoCheck: false,
      sandboxMode: this.options.sandboxMode ?? 'workspace-write',
      approvalPolicy: this.options.approvalPolicy ?? 'never',
    })
    this._abort = new AbortController()

    const { events } = await this._thread.runStreamed(args.intent, {
      signal: args.signal ?? this._abort.signal,
    })

    for await (const evt of events) {
      const out = translateThreadEvent(evt)
      if (out) yield out
      if (out?.type === 'done' || out?.type === 'error') return
    }
    // No explicit done — synthesize one so chanakya doesn't hang.
    yield { type: 'done', summary: '' }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}

export function translateThreadEvent(evt: any): AgentEvent | null {
  switch (evt?.type) {
    case 'thread.started': return { type: 'thought', text: `[thread ${evt.thread_id}]` }
    case 'item.completed': {
      const item = evt.item ?? {}
      switch (item.type) {
        case 'agent_message': return { type: 'message', text: String(item.text ?? '') }
        case 'reasoning': return { type: 'thought', text: String(item.text ?? '') }
        case 'command_execution': return {
          type: 'tool_call',
          name: 'bash',
          args: { command: item.command, exit_code: item.exit_code },
          callId: String(item.id ?? ''),
        }
        case 'file_change': return {
          type: 'tool_call',
          name: 'file_change',
          args: { changes: item.changes ?? [] },
          callId: String(item.id ?? ''),
        }
        case 'mcp_tool_call': return {
          type: 'tool_call',
          name: `${item.server}.${item.tool}`,
          args: item.arguments ?? {},
          callId: String(item.id ?? ''),
        }
        case 'web_search': return {
          type: 'tool_call',
          name: 'web_search',
          args: { query: item.query },
          callId: String(item.id ?? ''),
        }
        case 'todo_list': return null
        case 'error': return { type: 'error', kind: 'unknown', message: String(item.message ?? ''), retryable: false }
        default: return null
      }
    }
    case 'turn.completed': {
      const u = evt.usage ?? {}
      return {
        type: 'usage',
        inputTokens: Number(u.input_tokens ?? 0),
        outputTokens: Number(u.output_tokens ?? 0),
        cachedTokens: Number(u.cached_input_tokens ?? 0),
      }
    }
    case 'turn.failed': return { type: 'error', kind: 'unknown', message: String(evt.error?.message ?? ''), retryable: false }
    case 'error': return { type: 'error', kind: 'unknown', message: String(evt.message ?? ''), retryable: false }
    default: return null
  }
}
```

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/codex.test.ts
```

Expected: PASS — message + usage + done events all present.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/codex.ts tests/unit/agents/adapters/codex.test.ts
git commit -m "feat(p41-r5): CodexAgentAdapter.start drives Thread.runStreamed + translates ThreadEvent"
```

---

### Task 4: Translate `tool_call` variants for ThreadItem subtypes

**Files:**
- Modify: `tests/unit/agents/adapters/codex.test.ts`

(Implementation in Task 3 already covers `command_execution`, `file_change`, `mcp_tool_call`, `web_search`. This task verifies each.)

- [ ] **Step 1: Write the failing parametrized test**

```ts
// add to tests/unit/agents/adapters/codex.test.ts
import { translateThreadEvent } from '../../../../src/agents/adapters/codex'

describe('translateThreadEvent — ThreadItem subtypes', () => {
  it.each([
    [
      { type: 'item.completed', item: { type: 'command_execution', id: 'c1', command: 'ls', exit_code: 0 } },
      { type: 'tool_call', name: 'bash', args: { command: 'ls', exit_code: 0 }, callId: 'c1' },
    ],
    [
      { type: 'item.completed', item: { type: 'file_change', id: 'c2', changes: [{ path: 'a.ts', kind: 'add' }] } },
      { type: 'tool_call', name: 'file_change', args: { changes: [{ path: 'a.ts', kind: 'add' }] }, callId: 'c2' },
    ],
    [
      { type: 'item.completed', item: { type: 'mcp_tool_call', id: 'c3', server: 'chanakya', tool: 'read_file', arguments: { path: 'a.ts' } } },
      { type: 'tool_call', name: 'chanakya.read_file', args: { path: 'a.ts' }, callId: 'c3' },
    ],
    [
      { type: 'item.completed', item: { type: 'web_search', id: 'c4', query: 'foo' } },
      { type: 'tool_call', name: 'web_search', args: { query: 'foo' }, callId: 'c4' },
    ],
    [
      { type: 'item.completed', item: { type: 'reasoning', text: 'planning' } },
      { type: 'thought', text: 'planning' },
    ],
  ])('translates %j', (input, expected) => {
    expect(translateThreadEvent(input)).toEqual(expected)
  })
})
```

- [ ] **Step 2: Run to verify pass (Task 3 should cover these)**

```bash
npx vitest run tests/unit/agents/adapters/codex.test.ts
```

Expected: PASS.

- [ ] **Step 3: Commit if changes**

```bash
git add tests/unit/agents/adapters/codex.test.ts
git commit -m "test(p41-r5): cover all ThreadItem subtypes in translateThreadEvent"
```

---

### Task 5: Cancellation via AbortController

**Files:**
- Modify: `tests/unit/agents/adapters/codex.test.ts`

(Implementation in Task 3 wires `_abort = new AbortController()` and `cancel()` calls `_abort.abort()`. This task verifies.)

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/codex.test.ts
describe('CodexAgentAdapter.cancel', () => {
  it('aborts the running thread', async () => {
    const a = new CodexAgentAdapter({ apiKey: 'sk-test' })
    const events: any[] = []
    const it = a.start({ intent: 'x', model: 'gpt-5', sandboxRoot: '/tmp' })[Symbol.asyncIterator]()
    // Drain one event to ensure the thread is created
    await it.next()
    await a.cancel()
    expect((a as any)._abort?.signal.aborted).toBe(true)
  })
})
```

- [ ] **Step 2: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/codex.test.ts -t 'cancel'
```

Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/unit/agents/adapters/codex.test.ts
git commit -m "test(p41-r5): cancel() aborts the active codex thread"
```

---

### Task 6: Adapter registry — add `'codex'` case

**Files:**
- Modify: `src/agents/adapters/index.ts`
- Modify: `tests/unit/agents/adapters/index.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// add to tests/unit/agents/adapters/index.test.ts
import { CodexAgentAdapter } from '../../../../src/agents/adapters/codex'

describe('getAdapter — codex', () => {
  it('constructs CodexAgentAdapter when name = "codex"', () => {
    const a = getAdapter('codex', { apiKey: 'sk-test' })
    expect(a).toBeInstanceOf(CodexAgentAdapter)
    expect(a.name).toBe('codex')
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts -t 'codex'
```

Expected: FAIL — `unknown adapter: codex`.

- [ ] **Step 3: Add the case**

In `src/agents/adapters/index.ts`:

```ts
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex'

// ... in switch(name):
case 'codex':
  return new CodexAgentAdapter({
    apiKey: typeof options.apiKey === 'string' ? options.apiKey : (process.env.CODEX_API_KEY ?? process.env.OPENAI_API_KEY),
    baseUrl: typeof options.baseUrl === 'string' ? options.baseUrl : undefined,
    codexPathOverride: typeof options.codexPathOverride === 'string' ? options.codexPathOverride : undefined,
    sandboxMode: typeof options.sandboxMode === 'string' ? options.sandboxMode as any : 'workspace-write',
    approvalPolicy: typeof options.approvalPolicy === 'string' ? options.approvalPolicy as any : 'never',
  })
```

Update the `AdapterName` type union to include `'codex'`.

- [ ] **Step 4: Run to verify pass**

```bash
npx vitest run tests/unit/agents/adapters/index.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/adapters/index.ts tests/unit/agents/adapters/index.test.ts
git commit -m "feat(p41-r5): register CodexAgentAdapter in adapter registry"
```

---

### Task 7: Wire to `dispatch-one-task` (no new code, integration verification)

**Files:**
- Modify: `tests/unit/dispatch-one-task.test.ts`

OpenCode plan Task 10 already wired the adapter-tier branch in `dispatch-one-task.ts`. That branch calls `getAdapter(agentType, opts)` — adding the `'codex'` case in Task 6 makes Codex routable through `--adapter-tier=sdk`. Verify with a test.

- [ ] **Step 1: Write the verification test**

```ts
// add to tests/unit/dispatch-one-task.test.ts
it('routes codex + sdk tier through CodexAgentAdapter', async () => {
  const adapterStart = vi.fn(async function* () {
    yield { type: 'message', text: 'planning' }
    yield { type: 'done', summary: '' }
  })
  vi.doMock('../../src/agents/adapters', () => ({
    getAdapter: (name: string) => {
      if (name !== 'codex') throw new Error('expected codex')
      return {
        name: 'codex', supportedModels: () => ['gpt-5'],
        quota: async () => ({ remaining: 'unknown' as const, healthy: true }),
        start: adapterStart, cancel: async () => {},
      }
    },
  }))
  const result = await dispatchOneTask({
    runId: 'r-codex', taskId: 't-codex', name: 'smoke', intent: 'do',
    agentType: 'codex', baseBranch: 'main', adapterTier: 'sdk',
    _sandboxFactory: vi.fn(async () => ({
      root: '/tmp/sandbox', branch: 'feat/x',
      diffSinceBase: async () => '', remove: async () => {}, push: async () => {},
      createPR: async () => '', commitAll: async () => {}, commitAllowlisted: () => {},
      hasCommitsBeyondBase: () => false, hasUncommittedChanges: () => false,
      currentBranch: () => 'feat/x', remoteBranchUrl: () => null,
    })) as any,
  })
  expect(adapterStart).toHaveBeenCalled()
  expect(result.status).toBe('success')
})
```

- [ ] **Step 2: Run to verify pass**

```bash
npx vitest run tests/unit/dispatch-one-task.test.ts -t 'codex \\+ sdk tier'
```

Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/unit/dispatch-one-task.test.ts
git commit -m "test(p41-r5): verify codex routes through adapter-tier=sdk"
```

---

### Task 8: Live smoke test (gated)

**Files:**
- Create: `tests/integration/codex-adapter-smoke.test.ts`

- [ ] **Step 1: Write the gated test**

```ts
// tests/integration/codex-adapter-smoke.test.ts
import { describe, it, expect } from 'vitest'
import { CodexAgentAdapter } from '../../src/agents/adapters/codex'

const liveSmoke = process.env.CODEX_LIVE_SMOKE === '1'

describe.skipIf(!liveSmoke)('Codex adapter smoke', () => {
  it('runs a one-shot dispatch via the codex CLI', async () => {
    const a = new CodexAgentAdapter({ apiKey: process.env.OPENAI_API_KEY })
    const events: any[] = []
    for await (const e of a.start({
      intent: 'Print "hello" using bash and complete.',
      model: 'gpt-5',
      sandboxRoot: process.cwd(),
    })) {
      events.push(e)
      if (events.length > 50) break
    }
    expect(events.some(e => e.type === 'done')).toBe(true)
  }, 120_000)
})
```

- [ ] **Step 2: Run locally**

```bash
CODEX_LIVE_SMOKE=1 OPENAI_API_KEY=sk-... npx vitest run tests/integration/codex-adapter-smoke.test.ts
```

Expected: PASS (requires `codex` binary + valid OpenAI auth).

- [ ] **Step 3: Verify CI skip**

```bash
npx vitest run tests/integration/codex-adapter-smoke.test.ts
```

Expected: 0 run, 1 skipped.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/codex-adapter-smoke.test.ts
git commit -m "test(p41-r5): live smoke for Codex adapter (gated on CODEX_LIVE_SMOKE=1)"
```

---

### Task 9: Documentation

**Files:**
- Modify: `docs/harness.md`
- Modify: `docs/p41-cli-wrap-analysis.md`

- [ ] **Step 1: Update `docs/harness.md` adapter-tier section**

In the Adapter tier table from OpenCode plan Task 15, mark `codex` row as Phase 1 shipped:

```markdown
| codex | `CodexAgentAdapter` | Phase 1 (P41-r5) ✓ |
```

- [ ] **Step 2: Update `docs/p41-cli-wrap-analysis.md` §3 Codex row**

Add note:

```markdown
| **Codex** | First-party SDK | `@openai/codex-sdk@0.128.0` shipped (P41-r5); spawn-based wrapper over codex CLI binary, emits typed `ThreadEvent` stream. |
```

- [ ] **Step 3: Commit**

```bash
git add docs/harness.md docs/p41-cli-wrap-analysis.md
git commit -m "docs(p41-r5): document Codex adapter shipping in adapter-tier matrix"
```

---

### Task 10: Open the PR

- [ ] **Step 1: Push the branch**

```bash
git push origin feat/p41-r5-codex-adapter
```

- [ ] **Step 2: Open the PR**

```bash
gh pr create \
  --title "feat(p41-r5): Codex adapter — second AgentAdapter implementation" \
  --body "$(cat <<'EOF'
## Task
Phase 41 / r5 — Codex adapter via @openai/codex-sdk@0.128.0. Validates the AgentAdapter interface (built in p41-r3 OpenCode) holds for spawn-based SDKs.

## Changes
- New `src/agents/adapters/codex.ts` driving `Codex.startThread` + `Thread.runStreamed`
- `src/agents/adapters/index.ts` adds `'codex'` registry case
- Live smoke gated on `CODEX_LIVE_SMOKE=1`

## What this fixes
- **Class 1 (CLI subprocess opacity, Codex)** — typed `ThreadEvent` stream replaces stdio scrape
- **Class 9 (tracking gaps, Codex)** — `turn.completed.usage` provides per-turn token counts; `item.completed:command_execution` gives exit codes; `mcp_tool_call` exposes chanakya MCP traffic structurally

## Validation
- `npm test` passes
- Live smoke: `CODEX_LIVE_SMOKE=1 OPENAI_API_KEY=sk-... npx vitest run tests/integration/codex-adapter-smoke.test.ts`

## Plan reference
`docs/p41-arch/05-codex-adapter-plan.md` (Tasks 1-10)

## Pre-requisite
P41-r3 OpenCode adapter merged (provides `AgentAdapter` interface + dispatch routing)
EOF
)"
```

- [ ] **Step 3: Verify PR opened**

Reviewer focus: (a) ThreadEvent translation completeness, (b) MCP injection via `config.mcp_servers` passthrough — confirm chanakya HTTP MCP is reachable as a stdio MCP wrap, or document workaround.

---

## Self-review

**Spec coverage:**
- SDK install — Task 1 ✓
- Adapter stub — Task 2 ✓
- start() lifecycle — Task 3 ✓
- ThreadItem subtype translation — Task 4 ✓
- Cancellation — Task 5 ✓
- Registry — Task 6 ✓
- Dispatch wiring (verified, no new code) — Task 7 ✓
- Smoke + docs + PR — Tasks 8, 9, 10 ✓

**Out of scope confirmed:** AgentAdapter interface (built in OpenCode plan), per-(agent, model) scoring (Phase 2), ChatGPT Pro login flow (relies on user's `codex login`).

**Placeholder scan:** None.

**Type consistency:** `translateThreadEvent` returns `AgentEvent | null` matching union from OpenCode plan Task 2. `CodexAdapterOptions` matches what `getAdapter` constructs in Task 6.

---

## Risks

| Task | Risk | Mitigation |
|------|------|------------|
| 1 | `@openai/codex` binary doesn't ship for current platform | Fall back to `codexPathOverride`; document in adapter README |
| 3 | MCP injection via `config.mcp_servers` with `command: ['curl', '-N', url]` is hacky — codex CLI may not accept arbitrary commands as MCP servers | Live smoke catches this; alternative: write a per-task `~/.codex/config.toml` snippet that codex reads, similar to chanakya's settings.json pattern for Gemini |
| 3 | `signal: args.signal ?? this._abort.signal` — if both provided, only outer wins | Acceptable; chanakya passes one or the other |
| 4 | New ThreadItem subtypes added by OpenAI in future codex-sdk versions | `default: return null` tolerates gracefully |
| 6 | `CODEX_API_KEY` / `OPENAI_API_KEY` precedence | Documented in registry case; user can override per-dispatch |
| 8 | Live smoke flaky on rate limit | Gated on env, not in CI |

---

## Execution handoff

**Plan complete and saved to `docs/p41-arch/05-codex-adapter-plan.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — fresh subagent per task with reviews
**2. Inline Execution** — execute in this session

**Which approach?**
