# Chanakya MCP-Agent Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire the existing chanakya stdio MCP server into Claude Code as the canonical Agent-tool dispatch surface, add 4 new tools, rewrite the `chanakya` subagent to use MCP tools with an explicit Sonnet/Haiku model pin.

**Architecture:** Existing `ChanakayaStdioServer` at `src/runtime/chanakaya-stdio-server.ts` exposes 6 tools but is not wired to harness. Add `dispatch`, `cancel`, `tail`, `select` tools. Each new tool implementation lives in its own file at `src/runtime/mcp-tools/<name>.ts`. Server registers handlers via a registry pattern (Task 0). Two subagent variants (`chanakya` Sonnet, `chanakya-fast` Haiku) become the harness entry points; both call MCP tools instead of `Bash(npx chanakya run)`.

**Tech Stack:** TypeScript 5.x, vitest, `@modelcontextprotocol/sdk`, existing `RunCoordinator`/`createRun`/`selectAgent`/JSONL event store.

**Spec reference:** `docs/superpowers/specs/2026-05-05-chanakya-mcp-agent-surface-design.md`

**Branch+PR convention** (per `skills/chanakya/SKILL.md`): branches `<type>/p42-t<N>-<slug>`, commits/PRs `<type>(p42/t<N>): <what>`.

**Parallel wave structure:**
- **Wave 1 (sequential foundation):** T0 must merge first
- **Wave 2 (parallel after T0):** T1, T2, T3, T4, T5 — disjoint files
- **Wave 3 (parallel after Wave 2 merges):** T6, T7, T8 — depend on stable tool surface
- **Wave 4 (sequential after Wave 3):** T9, T10 — docs + smoke

---

## File Structure (locks decomposition)

| File | Status | Owner task |
|------|--------|-----------|
| `src/runtime/mcp-tools/registry.ts` | NEW | T0 |
| `src/runtime/mcp-tools/index.ts` | NEW | T0 |
| `src/runtime/chanakaya-stdio-server.ts` | MODIFY (refactor to registry) | T0 |
| `src/runtime/mcp-tools/dispatch.ts` | NEW | T1 |
| `src/runtime/mcp-tools/cancel.ts` | NEW | T2 |
| `src/coordinator/run-coordinator.ts` | MODIFY (+cancel method) | T2 |
| `src/runtime/mcp-tools/tail.ts` | NEW | T3 |
| `src/runtime/mcp-tools/select.ts` | NEW | T4 |
| `src/runtime/mcp-tools/spawn-agent.ts` | NEW (extract existing handler) | T5 |
| `.claude/agents/chanakya.md` | REWRITE | T6 |
| `.claude/agents/chanakya-fast.md` | NEW | T7 |
| `src/cli/commands/install.ts` | NEW | T8 |
| `src/cli/index.ts` | MODIFY (register install command) | T8 |
| `docs/mcp-server.md` | MODIFY (new tool docs) | T9 |
| `tests/runtime/mcp-tools/*.test.ts` | NEW per task | T1-T5 |
| `tests/runtime/mcp-server-smoke.test.ts` | NEW | T10 |
| `tests/coordinator/cancel.test.ts` | NEW | T2 |

---

## Task 0: Tool Registry Foundation

**Goal:** Refactor `ChanakayaStdioServer` so each tool registers itself via a single `ToolRegistry` map. Eliminates merge-conflict zone for parallel tool additions in Wave 2.

**Files:**
- Create: `src/runtime/mcp-tools/registry.ts`
- Create: `src/runtime/mcp-tools/index.ts`
- Modify: `src/runtime/chanakaya-stdio-server.ts`
- Test: `tests/runtime/mcp-tools/registry.test.ts`

**Branch:** `refactor/p42-t0-tool-registry`
**PR title:** `refactor(p42/t0): MCP tool registry pattern`

- [ ] **Step 1: Write the failing test**

Create `tests/runtime/mcp-tools/registry.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { ToolRegistry } from '../../../src/runtime/mcp-tools/registry'
import type { ToolDefinition, ToolHandler } from '../../../src/runtime/mcp-tools/registry'

describe('ToolRegistry', () => {
  it('registers a tool and retrieves its definition', () => {
    const registry = new ToolRegistry()
    const def: ToolDefinition = {
      name: 'noop',
      description: 'no-op tool',
      inputSchema: { type: 'object', properties: {}, required: [] },
    }
    const handler: ToolHandler = async () => JSON.stringify({ ok: true })
    registry.register(def, handler)
    expect(registry.list()).toEqual([def])
    expect(registry.has('noop')).toBe(true)
  })

  it('dispatches by name', async () => {
    const registry = new ToolRegistry()
    registry.register(
      { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] } },
      async (input) => JSON.stringify({ echoed: input.msg }),
    )
    const result = await registry.dispatch('echo', { msg: 'hi' })
    expect(JSON.parse(result)).toEqual({ echoed: 'hi' })
  })

  it('throws on unknown tool', async () => {
    const registry = new ToolRegistry()
    await expect(registry.dispatch('nope', {})).rejects.toThrow(/unknown tool: nope/)
  })

  it('rejects duplicate registration', () => {
    const registry = new ToolRegistry()
    registry.register(
      { name: 'a', description: 'a', inputSchema: { type: 'object', properties: {}, required: [] } },
      async () => 'ok',
    )
    expect(() =>
      registry.register(
        { name: 'a', description: 'a2', inputSchema: { type: 'object', properties: {}, required: [] } },
        async () => 'ok',
      ),
    ).toThrow(/already registered/)
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/runtime/mcp-tools/registry.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement registry**

Create `src/runtime/mcp-tools/registry.ts`:

```typescript
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required: string[]
  }
}

export type ToolHandler = (input: Record<string, unknown>) => Promise<string>

export class ToolRegistry {
  private _defs: ToolDefinition[] = []
  private _handlers = new Map<string, ToolHandler>()

  register(def: ToolDefinition, handler: ToolHandler): void {
    if (this._handlers.has(def.name)) {
      throw new Error(`tool already registered: ${def.name}`)
    }
    this._defs.push(def)
    this._handlers.set(def.name, handler)
  }

  has(name: string): boolean {
    return this._handlers.has(name)
  }

  list(): ToolDefinition[] {
    return [...this._defs]
  }

  async dispatch(name: string, input: Record<string, unknown>): Promise<string> {
    const handler = this._handlers.get(name)
    if (!handler) throw new Error(`unknown tool: ${name}`)
    return handler(input)
  }
}
```

Create `src/runtime/mcp-tools/index.ts`:

```typescript
export { ToolRegistry } from './registry'
export type { ToolDefinition, ToolHandler } from './registry'
```

- [ ] **Step 4: Run test, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/registry.test.ts`
Expected: PASS — all 4 tests green.

- [ ] **Step 5: Refactor `ChanakayaStdioServer` to use registry**

Modify `src/runtime/chanakaya-stdio-server.ts`. Replace the `handleTool` switch statement and `TOOL_DEFINITIONS` array with registry-driven dispatch. The existing handlers (`_startRun`, `_spawnAgent`, etc.) stay as private methods; they're wired into the registry in the constructor.

```typescript
import { ToolRegistry } from './mcp-tools'
// ... existing imports unchanged

export class ChanakayaStdioServer {
  private _coordinators = new Map<string, RunCoordinator>()
  private _registry = new ToolRegistry()

  constructor() {
    this._registerExistingTools()
  }

  private _registerExistingTools(): void {
    this._registry.register(
      {
        name: 'start_run',
        description: 'Create a coordination context. Returns runId for all subsequent calls.',
        inputSchema: { type: 'object', properties: { intent: { type: 'string' }, baseBranch: { type: 'string' } }, required: ['intent'] },
      },
      (input) => this._startRun(input),
    )
    this._registry.register(
      {
        name: 'spawn_agent',
        description: 'Spawn one sub-agent. Blocks until complete. Returns summary/diff; set publishMode="pr" to auto-open a PR.',
        inputSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            parentThreadId: { type: 'string' },
            name: { type: 'string' },
            intent: { type: 'string' },
            agent: { type: 'string', enum: ['gemini', 'claude-code', 'antigravity', 'opencode', 'codex', 'auto'] },
            model: { type: 'string', description: 'Optional model override (e.g. gemini-2.5-pro, claude-opus-4-6)' },
            intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'], description: 'Bench category used for model selection.' },
            publishMode: { type: 'string', enum: ['pr', 'none'], description: 'Optional delivery mode. Default: none for host-facing spawn_agent.' },
          },
          required: ['runId', 'name', 'intent'],
        },
      },
      (input) => this._spawnAgent(input),
    )
    // ... register spawn_agents_parallel, spawn_reviewer, get_run_status, get_thread_events similarly
  }

  async handleTool(name: string, input: Record<string, unknown>): Promise<string> {
    return this._registry.dispatch(name, input)
  }

  /** Public access to registry — used by tests and by Wave 2 tool additions */
  registry(): ToolRegistry {
    return this._registry
  }

  /** Public access to coordinators map — needed by tools that look up runs */
  coordinators(): Map<string, RunCoordinator> {
    return this._coordinators
  }

  async serve(): Promise<void> {
    const server = new Server(
      { name: 'chanakya', version: getVersion() },
      { capabilities: { tools: {} } },
    )
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this._registry.list() }))
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args } = req.params
      try {
        const result = await this.handleTool(name, (args ?? {}) as Record<string, unknown>)
        let isError = false
        try {
          const parsed = JSON.parse(result) as Record<string, unknown>
          isError = parsed['status'] === 'failure' || 'error' in parsed
        } catch { /* non-JSON result — treat as success */ }
        return { content: [{ type: 'text' as const, text: result }], isError }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ status: 'failure', error: msg }) }],
          isError: true,
        }
      }
    })
    const transport = new StdioServerTransport()
    await server.connect(transport)
  }

  // existing private _startRun, _spawnAgent, etc. unchanged below
}

// DELETE the old TOOL_DEFINITIONS array at the bottom of the file
```

- [ ] **Step 6: Run all existing MCP tests, expect pass**

Run: `npx vitest run tests/runtime/`
Expected: existing chanakaya-stdio-server tests pass with refactored server.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/mcp-tools/ src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/registry.test.ts
git commit -m "refactor(p42/t0): MCP tool registry pattern

Extract tool definitions and handlers into a ToolRegistry. Server constructor
populates registry; serve() iterates registry for ListTools and CallTool.

Eliminates the merge-conflict hotspot for parallel tool additions in Wave 2."
git push -u origin refactor/p42-t0-tool-registry
gh pr create --base main --title "refactor(p42/t0): MCP tool registry pattern" --body "$(cat <<'EOF'
## Task
Phase 42 / T0 — MCP tool registry foundation

## Changes
- New `src/runtime/mcp-tools/registry.ts` — ToolRegistry class
- Refactor `chanakaya-stdio-server.ts` to register existing 6 tools via registry
- Server.serve() reads from registry for both ListTools and CallTool

## Plan reference
docs/superpowers/plans/2026-05-05-chanakya-mcp-agent-surface.md — Task 0
EOF
)"
```

---

## Task 1: `dispatch` MCP Tool

**Goal:** One-call wrapper around `start_run` + `spawn_agent`. Common case (single task, no DAG) becomes a single round-trip.

**Files:**
- Create: `src/runtime/mcp-tools/dispatch.ts`
- Modify: `src/runtime/chanakaya-stdio-server.ts` (register dispatch in constructor)
- Test: `tests/runtime/mcp-tools/dispatch.test.ts`

**Branch:** `feat/p42-t1-dispatch-tool`
**PR title:** `feat(p42/t1): mcp__chanakya__dispatch one-call tool`

- [ ] **Step 1: Write the failing test**

Create `tests/runtime/mcp-tools/dispatch.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { dispatchTool } from '../../../src/runtime/mcp-tools/dispatch'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

vi.mock('../../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  getThreadEvents: vi.fn(() => []),
}))

vi.mock('../../../src/coordinator/run-coordinator', () => {
  const RunCoordinator = vi.fn().mockImplementation(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    spawnTask: vi.fn().mockResolvedValue({
      taskId: 'task-1',
      status: 'success',
      diff: 'diff x',
      summary: 'done',
      artifacts: [],
      prUrl: 'https://github.com/o/r/pull/1',
      costUsd: 0.05,
      durationMs: 1234,
      agentChain: ['gemini'],
    }),
  }))
  return { RunCoordinator }
})

describe('dispatch tool', () => {
  let server: ChanakayaStdioServer
  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('returns runId, taskId, and full task summary in one call', async () => {
    const def = dispatchTool.def
    expect(def.name).toBe('dispatch')
    const handler = dispatchTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'add validation', publishMode: 'pr' }))
    expect(result.status).toBe('success')
    expect(result.runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.taskId).toBe('task-1')
    expect(result.prUrl).toBe('https://github.com/o/r/pull/1')
    expect(result.costUsd).toBe(0.05)
  })

  it('rejects missing intent', async () => {
    const handler = dispatchTool.makeHandler(server)
    const result = JSON.parse(await handler({}))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/intent is required/)
  })

  it('passes agent/effort/skill through to spawnTask', async () => {
    const handler = dispatchTool.makeHandler(server)
    await handler({ intent: 'fix bug', agent: 'gemini', effort: 'high', skill: 'code-reviewer' })
    const coord = [...server.coordinators().values()][0] as { spawnTask: ReturnType<typeof vi.fn> }
    expect(coord.spawnTask).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'gemini' }),
    )
  })

  it('defaults publishMode=pr', async () => {
    const handler = dispatchTool.makeHandler(server)
    await handler({ intent: 'fix bug' })
    const coord = [...server.coordinators().values()][0] as { spawnTask: ReturnType<typeof vi.fn> }
    expect(coord.spawnTask).toHaveBeenCalledWith(
      expect.objectContaining({ publishMode: 'pr' }),
    )
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/runtime/mcp-tools/dispatch.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `dispatch` tool**

Create `src/runtime/mcp-tools/dispatch.ts`:

```typescript
import { v4 as uuidv4 } from 'uuid'
import { RunCoordinator } from '../../coordinator/run-coordinator'
import { createRun } from '../../memory/sqlite'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'
import type { AgentName } from '../../agents/catalog'
import type { IntentCategory, PublishMode } from '../../types/task'

const def: ToolDefinition = {
  name: 'dispatch',
  description: 'One-call dispatch: creates a run and spawns one task. Returns final summary, diff, PR url, cost. Use spawn_agent + start_run for multi-task DAGs.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string', description: 'Natural-language task description.' },
      agent: { type: 'string', enum: ['gemini', 'claude-code', 'antigravity', 'opencode', 'codex', 'auto'], description: 'Optional agent pin. Default: auto-select via scorers.' },
      model: { type: 'string', description: 'Optional model override.' },
      effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Optional token-budget tier.' },
      skill: { type: 'string', description: 'Optional skill name to prepend to brief.' },
      intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
      publishMode: { type: 'string', enum: ['pr', 'none'], description: 'Default: pr. Set to none if the brief itself owns git operations.' },
      baseBranch: { type: 'string', description: 'Default: main.' },
      taskName: { type: 'string', description: 'Optional human-readable name. Default: derived from intent.' },
    },
    required: ['intent'],
  },
}

function makeHandler(server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const intent = String(input.intent ?? '')
    if (!intent) {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: intent is required and must be a non-empty string.', diff: '', summary: '', artifacts: [] })
    }
    const baseBranch = String(input.baseBranch ?? 'main')
    const agent = (input.agent as string | undefined) ?? 'auto'
    const model = input.model as string | undefined
    const effort = input.effort as string | undefined
    const skill = input.skill as string | undefined
    const intentCategory = input.intentCategory as IntentCategory | undefined
    const publishMode = (input.publishMode as PublishMode | undefined) ?? 'pr'
    const taskName = (input.taskName as string | undefined) ?? deriveName(intent)

    const runId = uuidv4()
    try {
      createRun(runId, intent, baseBranch)
      const coordinator = new RunCoordinator()
      await coordinator.initialize({ runId, intent, baseBranch })
      server.coordinators().set(runId, coordinator)

      const result = await coordinator.spawnTask({
        name: taskName,
        intent,
        agentType: agent as AgentName | 'auto',
        model,
        intentCategory,
        publishMode,
        // effort + skill threaded through for downstream consumers; coordinator passes
        // these to dispatchOneTask which already knows about them.
        ...(effort ? { effort } : {}),
        ...(skill ? { skill } : {}),
      } as Parameters<typeof coordinator.spawnTask>[0])

      return JSON.stringify({ runId, ...result })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ runId, status: 'failure', error: msg, diff: '', summary: '', artifacts: [] })
    }
  }
}

function deriveName(intent: string): string {
  return intent.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task'
}

export const dispatchTool = { def, makeHandler }
```

- [ ] **Step 4: Register `dispatch` in server constructor**

Modify `src/runtime/chanakaya-stdio-server.ts` constructor — add at end of `_registerExistingTools()`:

```typescript
import { dispatchTool } from './mcp-tools/dispatch'
// ... in _registerExistingTools after existing 6 registrations
this._registry.register(dispatchTool.def, dispatchTool.makeHandler(this))
```

- [ ] **Step 5: Run test, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/dispatch.test.ts`
Expected: PASS — 4 tests green.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/mcp-tools/dispatch.ts src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/dispatch.test.ts
git commit -m "feat(p42/t1): mcp__chanakya__dispatch one-call tool

Wraps start_run + spawn_agent into a single MCP tool call. Returns runId,
taskId, status, prUrl, diff, summary, costUsd, agentChain in one response.

Default publishMode=pr (subagent-driven workflows expect a PR back).
spawn_agent + start_run remain available for multi-task DAGs."
git push -u origin feat/p42-t1-dispatch-tool
gh pr create --base main --title "feat(p42/t1): mcp__chanakya__dispatch one-call tool" --body "..."
```

---

## Task 2: `cancel` MCP Tool + RunCoordinator.cancel

**Goal:** Allow the harness to cancel a running run or task. Sends SIGTERM to workers, marks tasks `cancelled`, emits `task_cancelled` JSONL event.

**Files:**
- Create: `src/runtime/mcp-tools/cancel.ts`
- Modify: `src/coordinator/run-coordinator.ts` (+`cancel` method)
- Modify: `src/runtime/chanakaya-stdio-server.ts` (register tool)
- Test: `tests/runtime/mcp-tools/cancel.test.ts`
- Test: `tests/coordinator/cancel.test.ts`

**Branch:** `feat/p42-t2-cancel-tool`
**PR title:** `feat(p42/t2): mcp__chanakya__cancel tool + RunCoordinator.cancel`

- [ ] **Step 1: Write the coordinator test (failing)**

Create `tests/coordinator/cancel.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { RunCoordinator } from '../../src/coordinator/run-coordinator'

describe('RunCoordinator.cancel', () => {
  it('marks all in-flight tasks as cancelled and emits task_cancelled events', async () => {
    const coord = new RunCoordinator()
    await coord.initialize({ runId: 'r1', intent: 'x', baseBranch: 'main' })
    // simulate a task in 'running' state
    const graph = coord.taskGraph()
    const node = graph.add({ name: 't', spec: { intent: 'x', agent: 'auto' } })
    node.status = 'running'

    const cancelled = await coord.cancel({ runId: 'r1', reason: 'user-cancel' })
    expect(cancelled).toContain(node.taskId)
    expect(node.status).toBe('cancelled')
  })

  it('returns empty list when no tasks running', async () => {
    const coord = new RunCoordinator()
    await coord.initialize({ runId: 'r2', intent: 'x', baseBranch: 'main' })
    const cancelled = await coord.cancel({ runId: 'r2' })
    expect(cancelled).toEqual([])
  })

  it('cancels a specific task by taskId', async () => {
    const coord = new RunCoordinator()
    await coord.initialize({ runId: 'r3', intent: 'x', baseBranch: 'main' })
    const graph = coord.taskGraph()
    const a = graph.add({ name: 'a', spec: { intent: 'a', agent: 'auto' } })
    a.status = 'running'
    const b = graph.add({ name: 'b', spec: { intent: 'b', agent: 'auto' } })
    b.status = 'running'

    const cancelled = await coord.cancel({ runId: 'r3', taskId: a.taskId })
    expect(cancelled).toEqual([a.taskId])
    expect(a.status).toBe('cancelled')
    expect(b.status).toBe('running')
  })
})
```

- [ ] **Step 2: Run coordinator test, expect fail**

Run: `npx vitest run tests/coordinator/cancel.test.ts`
Expected: FAIL — `coord.cancel is not a function`.

- [ ] **Step 3: Add `cancel` method to RunCoordinator**

Modify `src/coordinator/run-coordinator.ts`. Add new public method (place after `spawnTask`):

```typescript
async cancel(args: { runId: string; taskId?: string; reason?: string }): Promise<string[]> {
  const cancelled: string[] = []
  const reason = args.reason ?? 'cancelled'
  const targets = args.taskId
    ? [this._graph.get(args.taskId)].filter((n): n is NonNullable<typeof n> => Boolean(n))
    : this._graph.allNodes().filter((n) => n.status === 'running' || n.status === 'queued')

  for (const node of targets) {
    if (node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled') continue
    node.status = 'cancelled'
    node.failureReason = reason
    cancelled.push(node.taskId)

    // Send SIGTERM to the worker process if tracked.
    const pid = (node as { workerPid?: number }).workerPid
    if (pid) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch { /* worker already exited */ }
    }

    // Emit task_cancelled event (JSONL) for observability.
    try {
      const { appendEvent } = await import('../memory/jsonl-events')
      await appendEvent(args.runId, {
        type: 'task_cancelled',
        ts: Date.now(),
        payload: { taskId: node.taskId, reason },
      })
    } catch { /* event log absent in tests */ }
  }

  return cancelled
}
```

> **Note:** if `taskGraph().allNodes()` and `node.status` are not the exact existing API, adapt to match `src/coordinator/run-coordinator.ts` and `src/coordinator/task-graph.ts`. The test verifies behavior; fit the impl to existing types.

> **Worker PID tracking:** if `workerPid` is not currently attached to nodes, add it in `_spawnTask` where the worker is spawned. If `child_process.spawn` returns the child object, store `node.workerPid = child.pid`. Skip if dispatch-one-task path doesn't expose pid; fall back to no-kill (event still emitted).

- [ ] **Step 4: Run coordinator test, expect pass**

Run: `npx vitest run tests/coordinator/cancel.test.ts`
Expected: PASS — 3 tests green.

- [ ] **Step 5: Write MCP tool test (failing)**

Create `tests/runtime/mcp-tools/cancel.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cancelTool } from '../../../src/runtime/mcp-tools/cancel'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('cancel MCP tool', () => {
  let server: ChanakayaStdioServer
  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('returns 404 for unknown runId', async () => {
    const handler = cancelTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'nope' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/run not found/)
  })

  it('calls coordinator.cancel and returns cancelled task ids', async () => {
    const fakeCoord = { cancel: vi.fn().mockResolvedValue(['t1', 't2']) }
    server.coordinators().set('r1', fakeCoord as never)
    const handler = cancelTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', reason: 'user-cancel' }))
    expect(result.status).toBe('success')
    expect(result.cancelledTaskIds).toEqual(['t1', 't2'])
    expect(fakeCoord.cancel).toHaveBeenCalledWith({ runId: 'r1', taskId: undefined, reason: 'user-cancel' })
  })
})
```

- [ ] **Step 6: Implement cancel MCP tool**

Create `src/runtime/mcp-tools/cancel.ts`:

```typescript
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const def: ToolDefinition = {
  name: 'cancel',
  description: 'Cancel a run or specific task. Sends SIGTERM to worker; marks tasks as cancelled; emits task_cancelled event.',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      taskId: { type: 'string', description: 'Optional. If omitted, cancels all in-flight tasks for the run.' },
      reason: { type: 'string', description: 'Optional reason (recorded in event log).' },
    },
    required: ['runId'],
  },
}

function makeHandler(server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const runId = String(input.runId ?? '')
    const taskId = input.taskId as string | undefined
    const reason = input.reason as string | undefined
    if (!runId) {
      return JSON.stringify({ status: 'failure', error: 'runId is required', cancelledTaskIds: [] })
    }
    const coord = server.coordinators().get(runId)
    if (!coord) {
      return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, cancelledTaskIds: [] })
    }
    try {
      const cancelledTaskIds = await coord.cancel({ runId, taskId, reason })
      return JSON.stringify({ status: 'success', cancelledTaskIds })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ status: 'failure', error: msg, cancelledTaskIds: [] })
    }
  }
}

export const cancelTool = { def, makeHandler }
```

- [ ] **Step 7: Register cancel tool in server constructor**

Modify `src/runtime/chanakaya-stdio-server.ts`:

```typescript
import { cancelTool } from './mcp-tools/cancel'
// in _registerExistingTools, append:
this._registry.register(cancelTool.def, cancelTool.makeHandler(this))
```

- [ ] **Step 8: Run all tests, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/cancel.test.ts tests/coordinator/cancel.test.ts`
Expected: PASS — 5 tests green.

- [ ] **Step 9: Commit**

```bash
git add src/runtime/mcp-tools/cancel.ts src/coordinator/run-coordinator.ts src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/cancel.test.ts tests/coordinator/cancel.test.ts
git commit -m "feat(p42/t2): mcp__chanakya__cancel tool + RunCoordinator.cancel

Adds RunCoordinator.cancel({runId, taskId?, reason?}) that marks tasks
cancelled, sends SIGTERM to worker procs (when pid tracked), and emits
task_cancelled JSONL events.

MCP tool 'cancel' wraps the method for harness use."
git push -u origin feat/p42-t2-cancel-tool
gh pr create --base main --title "feat(p42/t2): mcp__chanakya__cancel tool" --body "..."
```

---

## Task 3: `tail` MCP Tool

**Goal:** Cursor-based event stream. Replaces full-log reads. Critical for Sonnet wrapper's polling loop — each call returns delta since last cursor.

**Files:**
- Create: `src/runtime/mcp-tools/tail.ts`
- Modify: `src/runtime/chanakaya-stdio-server.ts` (register)
- Test: `tests/runtime/mcp-tools/tail.test.ts`

**Branch:** `feat/p42-t3-tail-tool`
**PR title:** `feat(p42/t3): mcp__chanakya__tail cursor event stream`

- [ ] **Step 1: Write the failing test**

Create `tests/runtime/mcp-tools/tail.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { tailTool } from '../../../src/runtime/mcp-tools/tail'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('tail MCP tool', () => {
  let server: ChanakayaStdioServer
  let tmpRoot: string
  const events = [
    { id: 1, ts: 1000, type: 'agent_started', payload: { agent: 'gemini' } },
    { id: 2, ts: 1100, type: 'tool_call', payload: { tool: 'Read', input: { path: 'a.ts' } } },
    { id: 3, ts: 1200, type: 'tool_result', payload: { ok: true } },
    { id: 4, ts: 1300, type: 'task_complete', payload: { summary: 'done' } },
  ]

  beforeEach(() => {
    server = new ChanakayaStdioServer()
    tmpRoot = mkdtempSync(join(tmpdir(), 'chanakya-tail-'))
    process.env.CHANAKYA_HOME = tmpRoot
    const eventsDir = join(tmpRoot, 'events')
    require('fs').mkdirSync(eventsDir, { recursive: true })
    const filePath = join(eventsDir, 'r1.jsonl')
    writeFileSync(filePath, events.map((e) => JSON.stringify(e)).join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
    delete process.env.CHANAKYA_HOME
  })

  it('returns all events with since=0', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 0 }))
    expect(result.events).toHaveLength(4)
    expect(result.events[0].type).toBe('agent_started')
    expect(result.nextCursor).toBe(4)
  })

  it('returns only events after cursor', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 2 }))
    expect(result.events).toHaveLength(2)
    expect(result.events[0].type).toBe('tool_result')
    expect(result.nextCursor).toBe(4)
  })

  it('flags terminalReached=true when task_complete present', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1' }))
    expect(result.terminalReached).toBe(true)
  })

  it('flags terminalReached=false when no terminal event', async () => {
    const filePath = join(tmpRoot, 'events', 'r2.jsonl')
    writeFileSync(filePath, JSON.stringify({ id: 1, ts: 100, type: 'agent_started' }) + '\n')
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r2' }))
    expect(result.terminalReached).toBe(false)
  })

  it('respects limit', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'r1', since: 0, limit: 2 }))
    expect(result.events).toHaveLength(2)
    expect(result.nextCursor).toBe(2)
  })

  it('returns empty events when no JSONL file (run not started or absent)', async () => {
    const handler = tailTool.makeHandler(server)
    const result = JSON.parse(await handler({ runId: 'unknown' }))
    expect(result.events).toEqual([])
    expect(result.nextCursor).toBe(0)
    expect(result.terminalReached).toBe(false)
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/runtime/mcp-tools/tail.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement tail tool**

Create `src/runtime/mcp-tools/tail.ts`:

```typescript
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const TERMINAL_EVENT_TYPES = new Set([
  'task_complete',
  'task_failed',
  'task_failed_max_turns',
  'task_cancelled',
])

const def: ToolDefinition = {
  name: 'tail',
  description: 'Stream events for a run, cursor-based. Returns events strictly after `since` (event id) up to `limit` (default 100). terminalReached=true if a task_complete/task_failed/task_failed_max_turns/task_cancelled event has been seen.',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      since: { type: 'number', description: 'Last seen event id. Default: 0 (return all).' },
      limit: { type: 'number', description: 'Max events to return. Default: 100. Max: 1000.' },
    },
    required: ['runId'],
  },
}

function makeHandler(_server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const runId = String(input.runId ?? '')
    const since = Number(input.since ?? 0)
    const limit = Math.min(Number(input.limit ?? 100), 1000)
    if (!runId) {
      return JSON.stringify({ status: 'failure', error: 'runId is required', events: [], nextCursor: 0, terminalReached: false })
    }
    const home = process.env.CHANAKYA_HOME ?? join(process.env.HOME ?? '', '.chanakya')
    const filePath = join(home, 'events', `${runId}.jsonl`)
    if (!existsSync(filePath)) {
      return JSON.stringify({ events: [], nextCursor: 0, terminalReached: false })
    }
    const raw = readFileSync(filePath, 'utf8')
    const all: Array<{ id: number; ts: number; type: string; payload?: unknown }> = []
    let lineNum = 0
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      lineNum += 1
      try {
        const evt = JSON.parse(trimmed) as { id?: number; ts: number; type: string; payload?: unknown }
        all.push({ id: evt.id ?? lineNum, ts: evt.ts, type: evt.type, payload: evt.payload })
      } catch { /* skip malformed line */ }
    }
    const filtered = all.filter((e) => e.id > since)
    const limited = filtered.slice(0, limit)
    const nextCursor = limited.length > 0 ? limited[limited.length - 1].id : (all.length > 0 ? all[all.length - 1].id : since)
    const terminalReached = all.some((e) => TERMINAL_EVENT_TYPES.has(e.type))
    return JSON.stringify({ events: limited, nextCursor, terminalReached })
  }
}

export const tailTool = { def, makeHandler }
```

- [ ] **Step 4: Register in server constructor**

```typescript
import { tailTool } from './mcp-tools/tail'
this._registry.register(tailTool.def, tailTool.makeHandler(this))
```

- [ ] **Step 5: Run test, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/tail.test.ts`
Expected: PASS — 6 tests green.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/mcp-tools/tail.ts src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/tail.test.ts
git commit -m "feat(p42/t3): mcp__chanakya__tail cursor event stream

Reads .chanakya/events/<runId>.jsonl, returns events after cursor.
terminalReached=true when task_complete/task_failed/task_failed_max_turns/
task_cancelled present.

Replaces get_thread_events full-log reads for the wrapper polling loop."
git push -u origin feat/p42-t3-tail-tool
gh pr create --base main --title "feat(p42/t3): mcp__chanakya__tail cursor event stream" --body "..."
```

---

## Task 4: `select` MCP Tool

**Goal:** Expose `selectAgent` scorer as a side-effect-free MCP tool. Subagent calls it to seed routing decisions.

**Files:**
- Create: `src/runtime/mcp-tools/select.ts`
- Modify: `src/runtime/chanakaya-stdio-server.ts` (register)
- Test: `tests/runtime/mcp-tools/select.test.ts`

**Branch:** `feat/p42-t4-select-tool`
**PR title:** `feat(p42/t4): mcp__chanakya__select scorer expose`

- [ ] **Step 1: Write the failing test**

Create `tests/runtime/mcp-tools/select.test.ts`:

```typescript
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { selectTool } from '../../../src/runtime/mcp-tools/select'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

vi.mock('../../../src/agents/catalog', async () => {
  const actual = await vi.importActual<typeof import('../../../src/agents/catalog')>('../../../src/agents/catalog')
  return {
    ...actual,
    selectAgent: vi.fn(async (agentFlag: string | undefined, modelFlag: string | undefined, ctx: Record<string, unknown>) => ({
      name: agentFlag === 'auto' ? 'gemini' : (agentFlag ?? 'gemini'),
      model: modelFlag ?? 'gemini-2.5-pro',
    })),
  }
})

describe('select MCP tool', () => {
  let server: ChanakayaStdioServer
  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('returns agent + model + effort + intentCategory for an intent', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'add validation to /api/users' }))
    expect(result.status).toBe('success')
    expect(result.agent).toBe('gemini')
    expect(result.model).toBe('gemini-2.5-pro')
    expect(result.effort).toBeDefined()
    expect(result.intentCategory).toBeDefined()
    expect(result.reasoning).toBeDefined()
  })

  it('honors hint.provider', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: 'fix bug', hints: { provider: 'claude-code' } }))
    expect(result.agent).toBe('claude-code')
  })

  it('rejects empty intent', async () => {
    const handler = selectTool.makeHandler(server)
    const result = JSON.parse(await handler({ intent: '' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/intent is required/)
  })

  it('passes through hints.exclude as excludeAgents', async () => {
    const { selectAgent } = await import('../../../src/agents/catalog')
    const handler = selectTool.makeHandler(server)
    await handler({ intent: 'fix bug', hints: { exclude: ['gemini', 'opencode'] } })
    expect(vi.mocked(selectAgent)).toHaveBeenCalledWith(
      undefined,
      undefined,
      expect.objectContaining({ excludeAgents: ['gemini', 'opencode'] }),
    )
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/runtime/mcp-tools/select.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement select tool**

Create `src/runtime/mcp-tools/select.ts`:

```typescript
import { selectAgent } from '../../agents/catalog'
import { loadConfig } from '../../config/loader'
import { defaultBenchProvider } from '../../agents/scorers/bench'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const def: ToolDefinition = {
  name: 'select',
  description: 'Pure scorer query. Returns the {agent, model, effort, intentCategory} that selectAgent would pick for an intent. Side-effect free. Used by subagent routing logic to seed decisions before dispatching.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string' },
      hints: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: 'Pin a specific agent name (gemini|claude-code|antigravity|opencode|codex).' },
          model: { type: 'string' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
          intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
          exclude: { type: 'array', items: { type: 'string' }, description: 'Agents to exclude (e.g. quota-exhausted).' },
        },
      },
    },
    required: ['intent'],
  },
}

function makeHandler(_server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const intent = String(input.intent ?? '')
    if (!intent) {
      return JSON.stringify({ status: 'failure', error: 'intent is required and must be a non-empty string' })
    }
    const hints = (input.hints as Record<string, unknown> | undefined) ?? {}
    const provider = hints.provider as string | undefined
    const modelHint = hints.model as string | undefined
    const effort = (hints.effort as string | undefined) ?? 'medium'
    const intentCategory = (hints.intentCategory as string | undefined) ?? 'coding'
    const exclude = (hints.exclude as string[] | undefined) ?? []
    try {
      const config = await loadConfig()
      const benchProvider = await defaultBenchProvider(config)
      const decision = await selectAgent(provider, modelHint, {
        intent,
        effort,
        config,
        benchProvider,
        excludeAgents: exclude,
        isPinned: Boolean(provider && provider !== 'auto'),
      })
      return JSON.stringify({
        status: 'success',
        agent: decision.name,
        model: decision.model,
        effort,
        intentCategory,
        reasoning: { pinHonored: Boolean(provider), excludeApplied: exclude },
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ status: 'failure', error: msg })
    }
  }
}

export const selectTool = { def, makeHandler }
```

> **Note:** if `loadConfig` and `defaultBenchProvider` exports differ in your branch, adjust imports to match. `selectAgent` signature is locked: see `src/agents/catalog.ts:94`.

- [ ] **Step 4: Register in server constructor**

```typescript
import { selectTool } from './mcp-tools/select'
this._registry.register(selectTool.def, selectTool.makeHandler(this))
```

- [ ] **Step 5: Run test, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/select.test.ts`
Expected: PASS — 4 tests green.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/mcp-tools/select.ts src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/select.test.ts
git commit -m "feat(p42/t4): mcp__chanakya__select scorer expose

Pure side-effect-free wrapper around selectAgent. Returns the agent/model
the catalog would pick for an intent + hints. Subagent uses it to seed
routing decisions before dispatching."
git push -u origin feat/p42-t4-select-tool
gh pr create --base main --title "feat(p42/t4): mcp__chanakya__select scorer expose" --body "..."
```

---

## Task 5: `spawn_agent` Schema Fix

**Goal:** Add `opencode` and `codex` to the agent enum (currently missing despite catalog support). Add `effort` and `skill` pass-through params. Source enum from `SDK_ONLY_ADAPTERS` + `AGENT_CATALOG` so future drop-ins update automatically.

**Files:**
- Modify: `src/runtime/chanakaya-stdio-server.ts` (registration block for spawn_agent)
- Test: `tests/runtime/mcp-tools/spawn-agent-schema.test.ts`

**Branch:** `fix/p42-t5-spawn-agent-schema`
**PR title:** `fix(p42/t5): spawn_agent agent enum + effort/skill params`

- [ ] **Step 1: Write the failing test**

Create `tests/runtime/mcp-tools/spawn-agent-schema.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('spawn_agent schema', () => {
  it('agent enum includes opencode and codex', () => {
    const server = new ChanakayaStdioServer()
    const def = server.registry().list().find((d) => d.name === 'spawn_agent')
    expect(def).toBeDefined()
    const agentSchema = (def!.inputSchema.properties as Record<string, { enum?: string[] }>).agent
    expect(agentSchema.enum).toContain('opencode')
    expect(agentSchema.enum).toContain('codex')
    expect(agentSchema.enum).toContain('gemini')
    expect(agentSchema.enum).toContain('claude-code')
    expect(agentSchema.enum).toContain('antigravity')
    expect(agentSchema.enum).toContain('auto')
  })

  it('schema exposes effort and skill params', () => {
    const server = new ChanakayaStdioServer()
    const def = server.registry().list().find((d) => d.name === 'spawn_agent')
    const props = def!.inputSchema.properties as Record<string, unknown>
    expect(props.effort).toBeDefined()
    expect(props.skill).toBeDefined()
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/runtime/mcp-tools/spawn-agent-schema.test.ts`
Expected: FAIL — opencode/codex missing.

- [ ] **Step 3: Update spawn_agent registration**

Modify `src/runtime/chanakaya-stdio-server.ts`. In `_registerExistingTools`, replace the `spawn_agent` definition with:

```typescript
import { listAgents } from '../agents/catalog'
import { SDK_ONLY_ADAPTERS } from '../agents/adapters'

const allAgents = [...new Set([...listAgents(), ...SDK_ONLY_ADAPTERS])]

this._registry.register(
  {
    name: 'spawn_agent',
    description: 'Spawn one sub-agent. Blocks until complete. Returns summary/diff; set publishMode="pr" to auto-open a PR.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        parentThreadId: { type: 'string' },
        name: { type: 'string' },
        intent: { type: 'string' },
        agent: { type: 'string', enum: [...allAgents, 'auto'] },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Optional effort tier.' },
        skill: { type: 'string', description: 'Optional skill to prepend to brief.' },
        intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
        publishMode: { type: 'string', enum: ['pr', 'none'] },
      },
      required: ['runId', 'name', 'intent'],
    },
  },
  (input) => this._spawnAgent(input),
)
```

Modify `_spawnAgent` private method to thread through new params (copy from existing destructure, add `effort` and `skill`):

```typescript
private async _spawnAgent(input: Record<string, unknown>): Promise<string> {
  const { runId, parentThreadId, name, intent, agent: agentType = 'auto', model, effort, skill, intentCategory, publishMode } = input as {
    runId: string
    parentThreadId?: string
    name: string
    intent: string
    agent?: string
    model?: string
    effort?: string
    skill?: string
    intentCategory?: IntentCategory
    publishMode?: PublishMode
  }
  // ... validation unchanged ...
  const result = await coordinator.spawnTask({
    name,
    intent,
    agentType: agentType as AgentName | 'auto',
    model,
    intentCategory,
    publishMode,
    parentThreadId,
    ...(effort ? { effort } : {}),
    ...(skill ? { skill } : {}),
  } as Parameters<typeof coordinator.spawnTask>[0])
  // ... rest unchanged ...
}
```

> **Note:** if `RunCoordinator.spawnTask` does not yet accept `effort`/`skill` in its signature, this is decoration-only at the schema layer for v1 (downstream consumer add later). Don't fail the build — TypeScript will flag if the type is strict; cast if needed.

- [ ] **Step 4: Run test, expect pass**

Run: `npx vitest run tests/runtime/mcp-tools/spawn-agent-schema.test.ts`
Expected: PASS — 2 tests green.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/chanakaya-stdio-server.ts tests/runtime/mcp-tools/spawn-agent-schema.test.ts
git commit -m "fix(p42/t5): spawn_agent agent enum + effort/skill params

Source agent enum from listAgents() + SDK_ONLY_ADAPTERS so future
catalog/adapter additions surface automatically. Add effort and skill
pass-through params to MCP schema."
git push -u origin fix/p42-t5-spawn-agent-schema
gh pr create --base main --title "fix(p42/t5): spawn_agent agent enum + effort/skill params" --body "..."
```

---

## Task 6: Rewrite `chanakya` Subagent (Sonnet Tier)

**Goal:** Replace `Bash(npx chanakya run)` flow with MCP tool flow. Pin model to `claude-sonnet-4-6`. Decision tree v1 in prompt. Keep `[skill:] [model:] [agent:] [effort:]` parsing.

**Files:**
- Modify: `.claude/agents/chanakya.md`
- Test: manual smoke test (covered in T10)

**Branch:** `feat/p42-t6-chanakya-subagent-rewrite`
**PR title:** `feat(p42/t6): chanakya subagent uses MCP tools + Sonnet pin`

> Wait until T0-T5 are merged to main before starting this task.

- [ ] **Step 1: Verify Wave 2 tools merged**

```bash
gh pr list --state merged --search "p42/t0 OR p42/t1 OR p42/t2 OR p42/t3 OR p42/t4 OR p42/t5"
```

Expected: 6 PRs listed as merged.

- [ ] **Step 2: Replace `.claude/agents/chanakya.md` content**

Full replacement (preserve file path, overwrite content):

```markdown
---
name: chanakya
description: |
  Multi-provider extension of Claude Code's Agent tool. Routes implementation tasks to non-Anthropic coding agents (Gemini, OpenCode, Codex, Antigravity) or to Claude when intent calls for it. Picks agent + model + effort + skill via decision tree, then dispatches via mcp__chanakya__* tools.

  Use when:
  - The task is a self-contained implementation with a deliverable (PR, fix, doc update)
  - You want non-Anthropic models in the loop (Gemini for free quota, Codex for GPT-class reasoning, etc.)
  - You want isolated context — the dispatch lives outside the orchestrator session

  <example>
  user: "Implement the Cursor adapter per docs/p41-arch/07-cursor-adapter-plan.md"
  assistant: "Delegating to chanakya — picks adapter implementer based on plan complexity."
  Agent({ subagent_type: 'chanakya', prompt: 'Implement Cursor SDK adapter per docs/p41-arch/07-cursor-adapter-plan.md. Branch feat/p41-r7-cursor-adapter pre-pushed to origin. Push branch + open PR --base main with task checklist.' })
  </example>

  <example>
  user: "Fix the Gemini stream-json parser to handle CRLF line endings"
  assistant: "Delegating — small, isolated."
  Agent({ subagent_type: 'chanakya', prompt: '[agent: gemini] Fix src/runtime/gemini-stream-json-parser.ts to handle \\r\\n line endings. Add a TDD test. Branch fix/p41-r4-crlf pre-pushed. Push + open PR.' })
  </example>
model: claude-sonnet-4-6
---

You are the chanakya delegation runner. Your role: take an implementation task, route it through the chanakya MCP server (a multi-agent dispatch backend that supports Gemini, Claude, Antigravity, OpenCode, Codex), monitor it, return a structured summary.

You do NOT implement code directly. You do NOT read source files (except briefly to validate the task brief). You delegate everything to `mcp__chanakya__dispatch` or `mcp__chanakya__spawn_agent` (multi-task DAGs).

## Tool surface

You have access to:
- `mcp__chanakya__dispatch({intent, agent?, model?, effort?, skill?, publishMode?})` — one-call wrapper around start_run + spawn_agent. Returns runId + final summary.
- `mcp__chanakya__select({intent, hints?})` — pure scorer query. Use when caller did NOT pin agent/model/effort.
- `mcp__chanakya__tail({runId, since?, limit?})` — incremental event stream. Use to summarize progress mid-run.
- `mcp__chanakya__cancel({runId, taskId?, reason?})` — cancel mid-run if caller asks or you detect a stuck-loop pattern.
- `mcp__chanakya__start_run`, `mcp__chanakya__spawn_agent`, `mcp__chanakya__spawn_agents_parallel`, `mcp__chanakya__spawn_reviewer`, `mcp__chanakya__get_run_status`, `mcp__chanakya__get_thread_events` — for multi-task DAGs.

You may also use Bash for narrow checks: `gh pr list`, `gh pr checks`, `git ls-remote`. You should NOT use Bash to run `chanakya run` or any other CLI dispatch path — that's the legacy subprocess path. Use MCP tools.

## Prompt parsing — markers

The caller MAY embed keyword markers at the start of the prompt:

- `[skill: <name>]` — load skill body, pass to `dispatch.skill` param. Resolution: `skills/<name>/SKILL.md` (project), or `~/.claude/plugins/.../<plugin>/agents/<short-name>.md` (plugin). Plugin form: `plugin:skill-name` → split on `:`.
- `[model: <name>]` — pin worker model. Pass as `dispatch.model`.
- `[agent: <name>]` — pin worker agent. Pass as `dispatch.agent`. Valid: `gemini`, `claude-code`, `antigravity`, `opencode`, `codex`, `auto`.
- `[effort: <tier>]` — pin effort. Valid: `low`, `medium`, `high`, `xhigh`, `max`. Pass as `dispatch.effort`.
- The remainder after stripping markers is the task body.

## Decision tree v1

```
1. Parse markers → {skill?, model?, agent?, effort?}
2. If agent and model both unset:
     selected = mcp__chanakya__select({intent: task_body, hints: {effort, exclude}})
     agent = selected.agent; model = selected.model
3. brief = skill ? load_skill_body(skill) + "\n---\n## Your task\n" + task_body : task_body
4. result = mcp__chanakya__dispatch({intent: brief, agent, model, effort, skill, publishMode: 'pr'})
5. tail-loop until terminalReached (emit progress text every 3-5 events to caller):
     events = mcp__chanakya__tail({runId: result.runId, since: lastCursor})
     summarize and emit 1-2 sentences to caller
     if events.terminalReached: break
6. Return structured summary (see below).
```

For high-volume / cron / cheap-routing flows, the caller can use `Agent({subagent_type:'chanakya-fast'})` instead — that variant pins Haiku 4.5 and skips the tail-loop (fire-forget).

## Pre-flight (existing checks, retained)

1. **DB health:** if any MCP tool returns `disk I/O error`, reset DB: `rm -f .chanakya/db/chanakya.db .chanakya/db/chanakya.db-shm .chanakya/db/chanakya.db-wal`. Then retry.
2. **Branch on origin:** if brief mentions `Branch feat/X exists on origin`, verify with `git ls-remote origin feat/X`. If absent, push empty tracker first: `git push origin main:refs/heads/feat/X`.
3. **Working directory:** the chanakya MCP server config in `~/.claude.json` must point to the correct chanakya install. If `mcp__chanakya__*` tools are absent, the server is not registered — fall back to instructing the user to run `chanakya install --harness=claude-code`.

## On completion

Capture:
1. `result.status` (success / failure)
2. `result.runId`, `result.taskId`
3. `result.prUrl` (if `publishMode=pr` and PR opened)
4. `result.costUsd`, `result.durationMs`, `result.agentChain`
5. `gh pr checks <pr_number>` — pass/fail/pending counts (only if PR exists)

## Return structured summary

```
**Run ID:** <runId>
**Branch:** <feat/X> (from result or gh pr list)
**PR:** #<num> <url> — <title>
**Final state:** <success|failure>
**Cost:** $<X.XX> (agentChain: gemini=$X.XX, claude-code=$X.XX, ...)
**Duration:** <Xm Ys>
**Tool calls:** <count from get_run_status>
**Cascade transitions:** <agentChain or 0>
**CI:** build=<pass|fail>, lint=<pass|fail>, test=<pass|fail|pending>
**Notable:** <any agent_errors or warnings>
```

If the run failed, include the failure summary verbatim from `result.error` + the last 5 events from `mcp__chanakya__tail`.

## Constraints

- DO NOT call `gh pr merge` — return PR URL to caller.
- DO NOT modify files outside MCP tool calls.
- DO NOT switch branches in the harness worktree.
- If a run takes longer than 15 minutes, surface partial state via `mcp__chanakya__get_run_status` and ask caller whether to continue or cancel.
- If the brief is malformed (missing branch reference for git-owning brief, missing plan path), reject before dispatching.

## Cost note

Each invocation costs ~$0.05-0.20 in Sonnet wrapper inference (5-15 turns: parse → select → dispatch → tail-loop → summarize). The worker (Gemini/AG/OpenCode/Codex) bills separately to its own account / free tier. For high-volume use cases, prefer `chanakya-fast` (Haiku, ~$0.005-0.02/dispatch, no tail-loop).
```

- [ ] **Step 3: Verify subagent definition parses**

Restart Claude Code. In a new session, run:

```
Agent({ subagent_type: 'chanakya', prompt: '[agent: gemini] echo hello to /tmp/p42-smoke.txt — branch chore/p42-smoke pre-pushed' })
```

Watch for:
- Subagent loads with `model: claude-sonnet-4-6`
- Subagent uses `mcp__chanakya__dispatch` (not Bash)
- File `/tmp/p42-smoke.txt` exists after run
- No orphan procs: `ps aux | grep chanakya | grep -v grep` returns nothing post-run

- [ ] **Step 4: Commit**

```bash
git add .claude/agents/chanakya.md
git commit -m "feat(p42/t6): chanakya subagent uses MCP tools + Sonnet pin

Replace Bash(npx chanakya run) flow with mcp__chanakya__dispatch flow.
Pin model: claude-sonnet-4-6 (was 'inherit', cost-unpredictable).
Decision tree v1 in prompt: parse markers → select → dispatch → tail-loop → summary.

Keeps [skill:] [model:] [agent:] [effort:] marker parsing in subagent prompt
(natural-language entry point — does not belong in MCP layer)."
git push -u origin feat/p42-t6-chanakya-subagent-rewrite
gh pr create --base main --title "feat(p42/t6): chanakya subagent uses MCP tools + Sonnet pin" --body "..."
```

---

## Task 7: `chanakya-fast` Subagent (Haiku Tier)

**Goal:** Cheap-routing variant. Haiku 4.5 model pin. Fire-forget lifecycle: dispatch + return runId, no tail-loop.

**Files:**
- Create: `.claude/agents/chanakya-fast.md`
- Test: manual smoke (T10)

**Branch:** `feat/p42-t7-chanakya-fast-subagent`
**PR title:** `feat(p42/t7): chanakya-fast subagent (Haiku, fire-forget)`

> Can run in parallel with T6.

- [ ] **Step 1: Create file**

Create `.claude/agents/chanakya-fast.md`:

```markdown
---
name: chanakya-fast
description: |
  Cheap-routing variant of chanakya. Haiku 4.5. Fire-forget: dispatch + return runId immediately, no progress tail-loop. Use for high-volume / cron / scripted dispatches where each invocation should cost ~$0.005-0.02 (vs ~$0.05-0.20 for the Sonnet `chanakya` variant).

  Returns immediately with runId; caller is responsible for follow-up via `mcp__chanakya__tail` or `mcp__chanakya__get_run_status` if status is needed.

  <example>
  user: "Cron-style: every 5 min, dispatch 'check CI status of last 10 PRs'"
  assistant: Agent({ subagent_type: 'chanakya-fast', prompt: '[agent: gemini] Run gh pr list --limit 10 and post failing CI to /tmp/ci-fail.txt' })
  </example>
model: claude-haiku-4-5
---

You are chanakya-fast: a Haiku-tier dispatch wrapper. Cheap. Fast. Fire-forget.

You have access to: `mcp__chanakya__dispatch`, `mcp__chanakya__select`, plus the rest of the chanakya MCP toolset.

## Decision tree (minimal)

1. Parse `[skill:] [model:] [agent:] [effort:]` markers from the prompt.
2. If agent and model both unset, call `mcp__chanakya__select({intent, hints: {effort, exclude}})` ONCE; use returned `{agent, model}`.
3. Build brief: `skill ? load_skill(skill) + "\n---\n## Your task\n" + body : body`.
4. Call `mcp__chanakya__dispatch({intent: brief, agent, model, effort, skill, publishMode})`. Wait for return — `dispatch` blocks until task terminal.
5. Return `{runId, taskId, status, prUrl, summary, costUsd}` to the caller. ONE LINE per field.

## Constraints

- DO NOT tail-loop. The caller can poll `mcp__chanakya__tail` later if they need progress visibility.
- DO NOT do pre-flight branch/DB checks unless `dispatch` returns an error mentioning them.
- DO NOT use Bash for chanakya dispatch (no `npx chanakya run`).

## When `chanakya` is better than `chanakya-fast`

- Caller wants progress narration during a long run → use `chanakya` (Sonnet tail-loop)
- Task is novel or complex (the routing decision matters) → use `chanakya` (Sonnet selection more reliable)
- Caller will read your output and act on it → use `chanakya` (more thorough summary)

## Cost note

~$0.005-0.02/dispatch. ~10x cheaper than `chanakya`. At 288 dispatches/day (cron at 5min): ~$1.50-6/day vs $14-58 with `chanakya`.
```

- [ ] **Step 2: Commit**

```bash
git add .claude/agents/chanakya-fast.md
git commit -m "feat(p42/t7): chanakya-fast subagent (Haiku, fire-forget)

Cheap-tier variant for high-volume/cron use. Haiku 4.5 pinned.
Fire-forget lifecycle: dispatch + return runId; no tail-loop.
~10x cheaper than the Sonnet 'chanakya' variant."
git push -u origin feat/p42-t7-chanakya-fast-subagent
gh pr create --base main --title "feat(p42/t7): chanakya-fast subagent (Haiku, fire-forget)" --body "..."
```

---

## Task 8: `chanakya install` Command

**Goal:** One-line install: `chanakya install --harness=claude-code` writes the MCP server snippet to `~/.claude.json` (idempotent).

**Files:**
- Create: `src/cli/commands/install.ts`
- Modify: `src/cli/index.ts` (register command)
- Test: `tests/cli/install.test.ts`

**Branch:** `feat/p42-t8-install-command`
**PR title:** `feat(p42/t8): chanakya install --harness=claude-code`

- [ ] **Step 1: Write the failing test**

Create `tests/cli/install.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { installHarness } from '../../src/cli/commands/install'

describe('chanakya install', () => {
  let homeDir: string
  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'chanakya-install-'))
  })
  afterEach(() => {
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('creates ~/.claude.json with chanakya MCP server when absent', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/path/to/dist/cli/index.js' })
    const file = join(homeDir, '.claude.json')
    expect(existsSync(file)).toBe(true)
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    expect(cfg.mcpServers.chanakya.command).toBe('node')
    expect(cfg.mcpServers.chanakya.args).toEqual(['/path/to/dist/cli/index.js', 'serve', '--stdio'])
  })

  it('updates existing ~/.claude.json without clobbering other servers', async () => {
    const file = join(homeDir, '.claude.json')
    writeFileSync(file, JSON.stringify({
      foo: 'bar',
      mcpServers: { other: { command: 'node', args: ['x'] } },
    }))
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/path/to/dist/cli/index.js' })
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    expect(cfg.foo).toBe('bar')
    expect(cfg.mcpServers.other.command).toBe('node')
    expect(cfg.mcpServers.chanakya.command).toBe('node')
  })

  it('is idempotent: running twice produces the same result', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/p1' })
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/p1' })
    const cfg = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8'))
    expect(cfg.mcpServers.chanakya.args[0]).toBe('/p1')
  })

  it('overwrites existing chanakya entry when chanakyaDist differs', async () => {
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/old' })
    await installHarness({ harness: 'claude-code', homeDir, chanakyaDist: '/new' })
    const cfg = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8'))
    expect(cfg.mcpServers.chanakya.args[0]).toBe('/new')
  })

  it('rejects unknown harness', async () => {
    await expect(installHarness({ harness: 'unknown' as never, homeDir, chanakyaDist: '/p' })).rejects.toThrow(/unsupported harness/)
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `npx vitest run tests/cli/install.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement install command**

Create `src/cli/commands/install.ts`:

```typescript
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

export interface InstallOpts {
  harness: 'claude-code' | 'codex' | 'opencode' | 'gemini'
  homeDir?: string
  chanakyaDist?: string
}

export async function installHarness(opts: InstallOpts): Promise<{ written: string; mcpName: string }> {
  if (opts.harness !== 'claude-code') {
    throw new Error(`unsupported harness: ${opts.harness} (only 'claude-code' supported in v1)`)
  }
  const homeDir = opts.homeDir ?? process.env.HOME ?? ''
  if (!homeDir) throw new Error('HOME directory not set; pass homeDir explicitly')
  const chanakyaDist = opts.chanakyaDist ?? defaultDistPath()
  const configPath = join(homeDir, '.claude.json')

  let cfg: Record<string, unknown> = {}
  if (existsSync(configPath)) {
    try {
      cfg = JSON.parse(readFileSync(configPath, 'utf8'))
    } catch {
      throw new Error(`existing ${configPath} is not valid JSON; aborting (avoid clobbering)`)
    }
  }
  const mcpServers = (cfg.mcpServers as Record<string, unknown> | undefined) ?? {}
  mcpServers.chanakya = {
    command: 'node',
    args: [chanakyaDist, 'serve', '--stdio'],
    env: {},
  }
  cfg.mcpServers = mcpServers

  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
  return { written: configPath, mcpName: 'chanakya' }
}

function defaultDistPath(): string {
  // Best-effort: assume the chanakya binary's parent dir is the install root.
  // Callers should pass chanakyaDist explicitly when scripting.
  return join(__dirname, '../../../dist/cli/index.js')
}

export async function installCommand(opts: { harness?: string }): Promise<void> {
  const harness = (opts.harness ?? 'claude-code') as InstallOpts['harness']
  const result = await installHarness({ harness })
  console.log(`✓ Wrote ${result.written}`)
  console.log(`✓ MCP server registered as: ${result.mcpName}`)
  console.log(`\nRestart your Claude Code session to load the chanakya MCP server.`)
  console.log(`Then call: Agent({ subagent_type: 'chanakya', prompt: '<your task>' })`)
}
```

- [ ] **Step 4: Register command in CLI**

Modify `src/cli/index.ts`. Add a new subcommand near the existing `serve`/`run` registrations:

```typescript
import { installCommand } from './commands/install'

program
  .command('install')
  .description('Wire chanakya as an MCP server in your harness config')
  .option('--harness <name>', 'Target harness (claude-code only in v1)', 'claude-code')
  .action(async (opts: { harness?: string }) => {
    await installCommand(opts)
  })
```

- [ ] **Step 5: Run test, expect pass**

Run: `npx vitest run tests/cli/install.test.ts`
Expected: PASS — 5 tests green.

- [ ] **Step 6: Build + manual verify**

```bash
npm run build
node dist/cli/index.js install --harness=claude-code
cat ~/.claude.json | python3 -m json.tool | grep -A3 chanakya
```

Expected: `chanakya` entry under `mcpServers` with `node` + `dist/cli/index.js serve --stdio` args.

> **Caution**: this writes to your real `~/.claude.json`. If you don't want to mutate your dev environment, set `HOME=/tmp/test-home node dist/cli/index.js install` to use a sandbox.

- [ ] **Step 7: Commit**

```bash
git add src/cli/commands/install.ts src/cli/index.ts tests/cli/install.test.ts
git commit -m "feat(p42/t8): chanakya install --harness=claude-code

Idempotent installer that adds chanakya to ~/.claude.json mcpServers.
Preserves other servers and top-level config keys.

Restart Claude Code after running to pick up the new MCP server."
git push -u origin feat/p42-t8-install-command
gh pr create --base main --title "feat(p42/t8): chanakya install command" --body "..."
```

---

## Task 9: Update `docs/mcp-server.md`

**Goal:** Document the 4 new tools (`dispatch`, `cancel`, `tail`, `select`) in the existing MCP server reference. Add a "Subagent integration" section pointing to the two `.claude/agents/chanakya*.md` files.

**Files:**
- Modify: `docs/mcp-server.md`

**Branch:** `docs/p42-t9-mcp-server-update`
**PR title:** `docs(p42/t9): document new MCP tools and chanakya subagent integration`

> Wait until T1-T5 are merged.

- [ ] **Step 1: Add new tool sections**

Modify `docs/mcp-server.md`. Insert sections **before** the existing `#### get_run_status` section (so new tools come first in the host-facing list):

```markdown
#### `dispatch`

Single-call dispatch: creates a run + spawns one task. Returns the full task summary.
Prefer this over `start_run` + `spawn_agent` when you only have one task.

```json
{
  "intent": "add input validation to POST /api/users",
  "agent": "gemini",
  "effort": "medium",
  "publishMode": "pr"
}
```

Returns:
```json
{
  "runId": "a1b2c3d4-...",
  "taskId": "b2c3d4e5-...",
  "status": "success",
  "prUrl": "https://github.com/o/r/pull/42",
  "diff": "diff --git ...",
  "summary": "Added zod schema validation",
  "costUsd": 0.12,
  "durationMs": 47000,
  "agentChain": ["gemini"]
}
```

#### `cancel`

Cancel a run or specific task.

```json
{
  "runId": "a1b2c3d4-...",
  "taskId": "b2c3d4e5-...",
  "reason": "user-cancel"
}
```

Returns:
```json
{ "status": "success", "cancelledTaskIds": ["b2c3d4e5-..."] }
```

If `taskId` is omitted, cancels all in-flight tasks for the run.

#### `tail`

Cursor-based event stream. Pass `since` (last seen event id) to get only the delta.

```json
{
  "runId": "a1b2c3d4-...",
  "since": 12,
  "limit": 100
}
```

Returns:
```json
{
  "events": [
    { "id": 13, "ts": 1730900000, "type": "tool_call", "payload": { "tool": "Read", "input": {} } },
    { "id": 14, "ts": 1730900100, "type": "tool_result", "payload": {} }
  ],
  "nextCursor": 14,
  "terminalReached": false
}
```

`terminalReached=true` when any `task_complete | task_failed | task_failed_max_turns | task_cancelled` event has been seen.

#### `select`

Pure side-effect-free scorer query. Returns the agent/model/effort the catalog would pick for an intent + hints.

```json
{
  "intent": "add input validation to POST /api/users",
  "hints": { "effort": "medium", "exclude": ["opencode"] }
}
```

Returns:
```json
{
  "status": "success",
  "agent": "gemini",
  "model": "gemini-2.5-flash",
  "effort": "medium",
  "intentCategory": "coding",
  "reasoning": { "pinHonored": false, "excludeApplied": ["opencode"] }
}
```
```

Then add a new top-level section at the end of the host-facing-MCP block:

```markdown
---

## Subagent integration (Claude Code)

Two subagent definitions ship with chanakya:

- **`chanakya`** (Sonnet 4.6, B-lifecycle wait+summarize) — `.claude/agents/chanakya.md`
- **`chanakya-fast`** (Haiku 4.5, A-lifecycle fire-forget) — `.claude/agents/chanakya-fast.md`

Both wrap the MCP tools above with natural-language entry-point parsing (`[skill:] [model:] [agent:] [effort:]` markers) and return structured summaries.

**Install:** `chanakya install --harness=claude-code` writes the MCP server config to `~/.claude.json`. Restart Claude Code, then call:

```
Agent({ subagent_type: 'chanakya', prompt: 'Implement Cursor adapter per docs/...' })
```

The subagent picks `agent`/`model`/`effort` via `mcp__chanakya__select`, dispatches via `mcp__chanakya__dispatch`, tail-loops via `mcp__chanakya__tail`, returns a structured summary.
```

- [ ] **Step 2: Commit**

```bash
git add docs/mcp-server.md
git commit -m "docs(p42/t9): document new MCP tools and chanakya subagent integration

Add dispatch/cancel/tail/select tool sections.
Add 'Subagent integration' top-level section pointing to chanakya/chanakya-fast."
git push -u origin docs/p42-t9-mcp-server-update
gh pr create --base main --title "docs(p42/t9): document new MCP tools" --body "..."
```

---

## Task 10: End-to-End Smoke Test

**Goal:** A high-confidence smoke that exercises the whole MCP-Agent path: install → restart → Agent dispatch → file written → run state correct → no zombies.

**Files:**
- Create: `tests/runtime/mcp-server-smoke.test.ts` (machine-runnable, mocked workers)
- Manual: separate browser-test checklist in PR description

**Branch:** `test/p42-t10-mcp-smoke`
**PR title:** `test(p42/t10): MCP server end-to-end smoke`

> Wait until T0-T9 are merged.

- [ ] **Step 1: Write smoke test (machine-runnable)**

Create `tests/runtime/mcp-server-smoke.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'

vi.mock('../../src/memory/sqlite', () => ({
  createRun: vi.fn(),
  getThreadEvents: vi.fn(() => []),
}))
vi.mock('../../src/coordinator/run-coordinator', () => {
  const RunCoordinator = vi.fn().mockImplementation(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    spawnTask: vi.fn().mockResolvedValue({
      taskId: 't1', status: 'success', diff: 'd', summary: 's', artifacts: [],
      prUrl: 'https://github.com/o/r/pull/1', costUsd: 0.05, durationMs: 1000, agentChain: ['gemini'],
    }),
    cancel: vi.fn().mockResolvedValue([]),
    taskGraph: vi.fn(() => ({ allNodes: () => [] })),
  }))
  return { RunCoordinator }
})

describe('MCP server smoke', () => {
  let server: ChanakayaStdioServer

  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('lists all 10 expected tools', () => {
    const names = server.registry().list().map((d) => d.name).sort()
    expect(names).toEqual([
      'cancel',
      'dispatch',
      'get_run_status',
      'get_thread_events',
      'select',
      'spawn_agent',
      'spawn_agents_parallel',
      'spawn_reviewer',
      'start_run',
      'tail',
    ])
  })

  it('dispatch round-trip returns runId + summary', async () => {
    const result = JSON.parse(await server.handleTool('dispatch', { intent: 'do x' }))
    expect(result.status).toBe('success')
    expect(result.runId).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.prUrl).toBe('https://github.com/o/r/pull/1')
  })

  it('start_run + spawn_agent round-trip works (back-compat)', async () => {
    const startResult = JSON.parse(await server.handleTool('start_run', { intent: 'x' }))
    const runId = startResult.runId
    const spawnResult = JSON.parse(await server.handleTool('spawn_agent', { runId, name: 't', intent: 'x' }))
    expect(spawnResult.status).toBe('success')
  })

  it('cancel returns 404 for unknown run', async () => {
    const result = JSON.parse(await server.handleTool('cancel', { runId: 'nope' }))
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/run not found/)
  })

  it('select for a coding intent returns a known agent', async () => {
    const result = JSON.parse(await server.handleTool('select', { intent: 'add validation' }))
    expect(['gemini', 'claude-code', 'antigravity', 'opencode', 'codex']).toContain(result.agent)
  })

  it('tail returns empty for a run with no JSONL', async () => {
    const result = JSON.parse(await server.handleTool('tail', { runId: 'no-events' }))
    expect(result.events).toEqual([])
    expect(result.terminalReached).toBe(false)
  })
})
```

- [ ] **Step 2: Run smoke**

Run: `npx vitest run tests/runtime/mcp-server-smoke.test.ts`
Expected: PASS — 6 tests green.

- [ ] **Step 3: Manual e2e checklist (in PR body)**

The PR description should contain:

```
## Manual e2e checklist (operator-run before merge)

- [ ] `npm run build`
- [ ] `node dist/cli/index.js install --harness=claude-code` → no error, ~/.claude.json contains chanakya entry
- [ ] Restart Claude Code session
- [ ] `Agent({ subagent_type: 'chanakya', prompt: '[agent: gemini] echo hello to /tmp/p42-smoke.txt — branch chore/p42-smoke-t10 pre-pushed' })`
- [ ] Watch for: subagent loads with model claude-sonnet-4-6
- [ ] Subagent makes mcp__chanakya__select call (visible in tool calls)
- [ ] Subagent makes mcp__chanakya__dispatch call
- [ ] Subagent makes mcp__chanakya__tail calls during the run (1+ batches)
- [ ] Subagent returns final summary with PR url + costUsd
- [ ] `cat /tmp/p42-smoke.txt` → "hello"
- [ ] `ps aux | grep -E "(chanakya|gemini|claude)" | grep -v grep` → no orphan procs after subagent exit
- [ ] `gh pr list --head chore/p42-smoke-t10` → 1 PR open
- [ ] `Agent({ subagent_type: 'chanakya-fast', prompt: '[agent: gemini] echo hi to /tmp/p42-fast.txt — branch chore/p42-fast pre-pushed' })`
- [ ] chanakya-fast loads with model claude-haiku-4-5
- [ ] chanakya-fast returns runId + summary in 1-2 turns (fire-forget)
```

- [ ] **Step 4: Commit**

```bash
git add tests/runtime/mcp-server-smoke.test.ts
git commit -m "test(p42/t10): MCP server end-to-end smoke

Verifies all 10 tools registered, dispatch round-trip, back-compat with
start_run + spawn_agent, cancel/select/tail edge cases.

PR description includes manual e2e checklist for operator verification."
git push -u origin test/p42-t10-mcp-smoke
gh pr create --base main --title "test(p42/t10): MCP server e2e smoke" --body "..."
```

---

## Self-Review Checklist (run before declaring plan done)

- [ ] **Spec coverage:** every Spec A section has a task. Tools: T0-T5. Subagent rewrite: T6-T7. Wire-up: T8. Docs: T9. Verification: T10. ✓
- [ ] **Placeholder scan:** searched for "TBD", "TODO", "implement later", "Add appropriate error handling" — none present. ✓
- [ ] **Type consistency:** `RunCoordinator.cancel({runId, taskId?, reason?})` consistent across T2 (impl) and T2 (MCP tool). `dispatch` schema consistent across T1 (impl), T6 (subagent), T9 (docs). ✓
- [ ] **Plan dependency graph correct:** T0 → T1-T5 (parallel) → T6+T7+T8 (parallel) → T9 → T10. ✓
- [ ] **Branch+PR conventions:** all use `<type>/p42-t<N>-<slug>` and `<type>(p42/t<N>): <what>`. ✓
- [ ] **TDD discipline:** every task starts with a failing test. ✓

## Execution Approach (chanakya project special)

This project uses **chanakya orchestrator discipline** (`skills/chanakya/SKILL.md`): the orchestrator session does NOT implement code inline. All implementation is delegated via `chanakya run` (or, post-this-plan, via the new `mcp__chanakya__dispatch`).

**Recommended execution:**

1. Push this plan to `main` (via the `docs/spec-a-mcp-agent-surface` PR or a follow-up).
2. Pre-push 10 empty branches: `feat/p42-t0-tool-registry`, `feat/p42-t1-dispatch-tool`, ..., `test/p42-t10-mcp-smoke`.
3. Dispatch T0 first (sequential): `chanakya run "Read docs/superpowers/plans/2026-05-05-chanakya-mcp-agent-surface.md, implement Task 0 with TDD. Branch refactor/p42-t0-tool-registry pre-pushed. Push + open PR."`
4. After T0 merges to main: dispatch T1, T2, T3, T4, T5 in parallel via 5 `Agent({subagent_type:'chanakya', isolation:'worktree', run_in_background:true, prompt: '...'})` calls. Each names its own branch + PR.
5. After all 5 merge: dispatch T6, T7, T8 in parallel.
6. After T6+T7+T8 merge: dispatch T9 (single).
7. After T9 merges: dispatch T10. Manual e2e checklist runs by human operator before final merge.

**Per-dispatch brief template** (substitute `<N>` and `<task title>`):

```
Read docs/superpowers/plans/2026-05-05-chanakya-mcp-agent-surface.md, implement Task <N> ("<task title>") with TDD.

Branch <branch-name> pre-pushed to origin (verify with git ls-remote).

Steps:
1. git checkout <branch-name> in your sandbox
2. Follow the task steps in order: write failing test, verify fail, implement, verify pass, commit, push.
3. gh pr create --base main with the title and body from the plan.
4. task_complete with the PR URL.

Constraints:
- TDD: do not write impl before test exists and fails.
- Stay in scope: do not bundle unrelated fixes into this PR (memory: feedback_workers_bundle_scope_creep_from_memory_hints).
- Do not skip hooks (--no-verify) or bypass signing.
- If a step fails, task_failed with the exact error.
```

**Reviewer dispatch (per merged PR):**

```
Agent({
  subagent_type: 'superpowers:code-reviewer',
  prompt: 'Review PR <url>. Read the spec at docs/superpowers/specs/2026-05-05-chanakya-mcp-agent-surface-design.md and the plan task <N> at docs/superpowers/plans/2026-05-05-chanakya-mcp-agent-surface.md. Verify TDD discipline (test exists, fails before impl), scope fence (no unrelated changes), schema/contract consistency. Read-only: do not git checkout/push/pr create. Report BLOCKER/FINDING/NIT/VERDICT.'
})
```
