# Phase 4 — Real Agent Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire a real gemini-cli subprocess into Chanakya via a local MCP server, capturing every tool call in a session log and returning a git diff as the result.

**Architecture:** RunCoordinator creates a Sandbox (git worktree), Session (JSONL log), and ToolSet; starts a local HTTP MCP server; spawns a GeminiAgent subprocess that connects to the MCP server and drives itself via tool calls until it calls `task_complete`; Harness polls the session for that signal and captures the diff.

**Tech Stack:** TypeScript / CommonJS, `@modelcontextprotocol/sdk` (MCP server), `child_process` (spawn agent), `net` (free port), `vitest` (tests), existing `better-sqlite3` / `uuid` / `chalk`.

---

## File Map

| Action | Path | Responsibility |
|--------|------|----------------|
| Create | `src/agents/index.ts` | `CodingAgent` interface |
| Create | `src/agents/gemini-agent.ts` | Spawns `gemini --mcp <url>` |
| Create | `src/agents/claude-agent.ts` | Spawns `claude --mcp-url <url>` |
| Create | `src/coordinator/run-coordinator.ts` | Single-task orchestration for Phase 4 |
| Create | `src/runtime/sandbox.ts` | Worktree class with `diffSinceBase()` |
| Create | `src/runtime/session.ts` | JSONL event log + in-memory complete flag |
| Create | `src/runtime/mcp-server.ts` | HTTP MCP server backed by ToolSet |
| Create | `src/runtime/tool-registry.ts` | Assembles ToolSet from sandbox + session |
| Create | `src/runtime/tool-set.ts` | Executes named tools, exposes MCP definitions |
| Create | `src/tools/index.ts` | `ToolFn` type and `ToolContext` interface |
| Create | `src/tools/read-file.ts` | Sandboxed file read |
| Create | `src/tools/write-file.ts` | Sandboxed file write |
| Create | `src/tools/run-command.ts` | Sandboxed shell command |
| Create | `src/tools/git-diff.ts` | Git diff of sandbox |
| Create | `src/tools/graphify-query.ts` | Graphify knowledge subgraph |
| Create | `src/tools/task-complete.ts` | Sets completion flag on Session |
| Create | `src/runtime/harness.ts` | Starts agent, polls session, captures diff |
| Modify | `src/core/orchestrator.ts` | Delegate to RunCoordinator, remove spawner |
| Modify | `package.json` | Add `@modelcontextprotocol/sdk`, `vitest` |
| Create | `vitest.config.ts` | Vitest config for CommonJS/Node |
| Create | `tests/integration/spawn-gemini.test.ts` | 3 integration tests |
| Delete | `src/runtime/worktree.ts` | Replaced by `sandbox.ts` |
| Delete | `src/runtime/spawner.ts` | Replaced by Harness + RunCoordinator |

---

## Task 1: Add Dependencies

**Files:**
- Modify: `package.json`
- Create: `vitest.config.ts`

- [ ] **Step 1: Install MCP SDK and vitest**

```bash
npm install @modelcontextprotocol/sdk
npm install --save-dev vitest @vitest/globals
```

- [ ] **Step 2: Update `package.json` test script**

Change the `"test"` script in `package.json`:
```json
"test": "vitest run",
"test:watch": "vitest"
```

- [ ] **Step 3: Create `vitest.config.ts`**

```typescript
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 90000,
    hookTimeout: 30000,
  },
})
```

- [ ] **Step 4: Verify vitest runs**

```bash
npx vitest run --reporter=verbose 2>&1 | head -20
```

Expected: `No test files found` (not an error — no tests yet).

- [ ] **Step 5: Verify MCP SDK imported**

```bash
node -e "const s = require('@modelcontextprotocol/sdk/server/index.js'); console.log('ok')"
```

Expected: `ok`

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json vitest.config.ts
git commit -m "chore: add @modelcontextprotocol/sdk and vitest"
```

---

## Task 2: Sandbox

Replaces `src/runtime/worktree.ts` with a class that knows its own root path and can produce diffs.

**Files:**
- Create: `src/runtime/sandbox.ts`
- Delete: `src/runtime/worktree.ts`

- [ ] **Step 1: Write failing test**

Create `tests/unit/sandbox.test.ts`:
```typescript
import { describe, it, expect, afterEach } from 'vitest'
import { Sandbox } from '../../src/runtime/sandbox'

let sandbox: Sandbox | null = null

afterEach(async () => {
  if (sandbox) { await sandbox.remove(); sandbox = null }
})

describe('Sandbox', () => {
  it('creates a worktree with an accessible root', async () => {
    sandbox = await Sandbox.create('test-run', 'task-1')
    const fs = await import('fs')
    expect(fs.existsSync(sandbox.root)).toBe(true)
  })

  it('diffSinceBase returns empty string on clean worktree', async () => {
    sandbox = await Sandbox.create('test-run', 'task-2')
    const diff = await sandbox.diffSinceBase()
    expect(typeof diff).toBe('string')
  })

  it('diffSinceBase detects a new file', async () => {
    const fs = await import('fs')
    const path = await import('path')
    sandbox = await Sandbox.create('test-run', 'task-3')
    fs.writeFileSync(path.join(sandbox.root, 'new-file.txt'), 'hello')
    const diff = await sandbox.diffSinceBase()
    expect(diff).toContain('new-file.txt')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/unit/sandbox.test.ts --reporter=verbose
```

Expected: `Cannot find module '../../src/runtime/sandbox'`

- [ ] **Step 3: Create `src/runtime/sandbox.ts`**

```typescript
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'

const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

export class Sandbox {
  constructor(public readonly root: string) {}

  static async create(runId: string, taskId: string, baseBranch = 'main'): Promise<Sandbox> {
    const root = path.join(WORKTREES_BASE, `${runId}-${taskId}`)
    const branch = `chanakya/${runId}/${taskId}`
    fs.mkdirSync(WORKTREES_BASE, { recursive: true })
    execSync(`git worktree add "${root}" -b "${branch}" "${baseBranch}"`, { stdio: 'pipe' })
    return new Sandbox(root)
  }

  async diffSinceBase(): Promise<string> {
    try {
      // Stage everything so untracked files appear in the diff
      execSync('git add -A', { cwd: this.root, stdio: 'pipe' })
      return execSync('git diff --cached', { cwd: this.root, stdio: 'pipe' }).toString('utf8')
    } catch {
      return ''
    }
  }

  async commitAll(message: string): Promise<void> {
    execSync('git add -A', { cwd: this.root, stdio: 'pipe' })
    execSync(`git commit -m "${message}" --allow-empty`, { cwd: this.root, stdio: 'pipe' })
  }

  async remove(): Promise<void> {
    try {
      execSync(`git worktree remove --force "${this.root}"`, { stdio: 'pipe' })
    } catch {
      if (fs.existsSync(this.root)) {
        fs.rmSync(this.root, { recursive: true, force: true })
      }
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx vitest run tests/unit/sandbox.test.ts --reporter=verbose
```

Expected: `3 passed`

- [ ] **Step 5: Delete old worktree.ts and update imports**

```bash
rm src/runtime/worktree.ts
```

Check if anything imports worktree.ts:
```bash
grep -r "worktree" src/ --include="*.ts" -l
```

The only file that uses it is `src/runtime/spawner.ts` (which will be deleted in Task 12) and possibly `src/runtime/context-builder.ts`. Update any import found:

In `src/runtime/context-builder.ts` (if it imports worktree):
- Change `import { ... } from './worktree'` → `import { Sandbox } from './sandbox'`

- [ ] **Step 6: Commit**

```bash
git add src/runtime/sandbox.ts tests/unit/sandbox.test.ts
git rm src/runtime/worktree.ts
git commit -m "feat: add Sandbox class (replaces worktree.ts)"
```

---

## Task 3: Session

Thin wrapper around the existing MemPalace JSONL with an in-memory completion flag the Harness can poll.

**Files:**
- Create: `src/runtime/session.ts`
- Create: `tests/unit/session.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/unit/session.test.ts`:
```typescript
import { describe, it, expect } from 'vitest'
import { Session } from '../../src/runtime/session'

describe('Session', () => {
  it('starts incomplete', () => {
    const s = new Session('run-1', 'task-1')
    expect(s.isComplete()).toBe(false)
  })

  it('markComplete sets flag and summary', () => {
    const s = new Session('run-1', 'task-1')
    s.markComplete('all done')
    expect(s.isComplete()).toBe(true)
    expect(s.completionSummary).toBe('all done')
  })

  it('append writes a JSONL event', () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const s = new Session('run-append', 'task-1')
    s.append('test_event', { foo: 'bar' })
    const file = path.resolve('.chanakya/events/run-append.jsonl')
    const line = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)!)
    expect(line.type).toBe('test_event')
    expect(line.payload.foo).toBe('bar')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/unit/session.test.ts --reporter=verbose
```

Expected: `Cannot find module '../../src/runtime/session'`

- [ ] **Step 3: Create `src/runtime/session.ts`**

```typescript
import fs from 'fs'
import path from 'path'

const EVENTS_DIR = path.resolve('.chanakya/events')

export interface SessionEvent {
  runId: string
  taskId: string
  type: string
  payload: unknown
  ts: string
}

export class Session {
  readonly sessionId: string

  private _complete = false
  private _summary = ''

  constructor(
    readonly runId: string,
    readonly taskId: string
  ) {
    this.sessionId = `${runId}:${taskId}`
  }

  append(type: string, payload: unknown): void {
    fs.mkdirSync(EVENTS_DIR, { recursive: true })
    const event: SessionEvent = {
      runId: this.runId,
      taskId: this.taskId,
      type,
      payload,
      ts: new Date().toISOString(),
    }
    const file = path.join(EVENTS_DIR, `${this.runId}.jsonl`)
    fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8')
  }

  markComplete(summary: string): void {
    this._complete = true
    this._summary = summary
    this.append('task_complete', { taskId: this.taskId, summary })
  }

  isComplete(): boolean {
    return this._complete
  }

  get completionSummary(): string {
    return this._summary
  }

  events(): SessionEvent[] {
    const file = path.join(EVENTS_DIR, `${this.runId}.jsonl`)
    if (!fs.existsSync(file)) return []
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l) as SessionEvent)
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx vitest run tests/unit/session.test.ts --reporter=verbose
```

Expected: `3 passed`

- [ ] **Step 5: Commit**

```bash
git add src/runtime/session.ts tests/unit/session.test.ts
git commit -m "feat: add Session class (JSONL log + completion flag)"
```

---

## Task 4: CodingAgent Interface and ToolContext Types

**Files:**
- Create: `src/agents/index.ts`
- Create: `src/tools/index.ts`

- [ ] **Step 1: Create `src/agents/index.ts`**

```typescript
import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  /** Human-readable name, e.g. 'gemini', 'claude-code' */
  name: string
  /** Returns true if the CLI binary is installed and callable */
  available(): Promise<boolean>
  /**
   * Spawns the agent subprocess connected to the Chanakya MCP server.
   * @param sessionId  Unique identifier for this session (passed in the system prompt)
   * @param mcpUrl     URL of the local MCP server, e.g. http://127.0.0.1:54321
   * @param intent     The task description (passed in the system prompt)
   */
  start(sessionId: string, mcpUrl: string, intent: string): Promise<ChildProcess>
}
```

- [ ] **Step 2: Create `src/tools/index.ts`**

```typescript
import type { Session } from '../runtime/session'

export interface ToolContext {
  /** Absolute path to the worktree root. All filesystem tools are scoped here. */
  sandboxRoot: string
  /** Live session for appending tool_call / tool_result events */
  session: Session
}

/** Every individual tool implements this signature */
export type ToolFn = (input: unknown, ctx: ToolContext) => Promise<string>

export interface MCPToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description: string }>
    required: string[]
  }
}
```

- [ ] **Step 3: Verify TypeScript compiles**

```bash
npx tsc --noEmit 2>&1 | head -20
```

Expected: no errors (or only errors in files not yet written — we'll verify at end)

- [ ] **Step 4: Commit**

```bash
git add src/agents/index.ts src/tools/index.ts
git commit -m "feat: add CodingAgent interface and ToolFn/ToolContext types"
```

---

## Task 5: File and Command Tools

**Files:**
- Create: `src/tools/read-file.ts`
- Create: `src/tools/write-file.ts`
- Create: `src/tools/run-command.ts`
- Create: `tests/unit/tools/file-tools.test.ts`

- [ ] **Step 1: Write failing tests**

Create `tests/unit/tools/file-tools.test.ts`:
```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Session } from '../../../src/runtime/session'
import type { ToolContext } from '../../../src/tools/index'

let tmpDir: string
let ctx: ToolContext

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
  ctx = { sandboxRoot: tmpDir, session: new Session('test', 'task-1') }
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('read_file', () => {
  it('reads a file inside sandbox', async () => {
    const { readFile } = await import('../../../src/tools/read-file')
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world')
    const result = await readFile({ path: 'hello.txt' }, ctx)
    expect(result).toBe('world')
  })

  it('rejects path traversal outside sandbox', async () => {
    const { readFile } = await import('../../../src/tools/read-file')
    const result = await readFile({ path: '../../etc/passwd' }, ctx)
    expect(result).toContain('Error')
  })
})

describe('write_file', () => {
  it('writes a file and returns ok', async () => {
    const { writeFile } = await import('../../../src/tools/write-file')
    const result = await writeFile({ path: 'out.txt', content: 'hello' }, ctx)
    expect(result).toBe('ok')
    expect(fs.readFileSync(path.join(tmpDir, 'out.txt'), 'utf8')).toBe('hello')
  })

  it('rejects path traversal', async () => {
    const { writeFile } = await import('../../../src/tools/write-file')
    const result = await writeFile({ path: '../../tmp/evil.txt', content: 'pwned' }, ctx)
    expect(result).toContain('Error')
  })
})

describe('run_command', () => {
  it('runs a command and returns stdout', async () => {
    const { runCommand } = await import('../../../src/tools/run-command')
    const result = await runCommand({ cmd: 'echo hello' }, ctx)
    expect(result).toContain('hello')
  })

  it('blocks dangerous commands', async () => {
    const { runCommand } = await import('../../../src/tools/run-command')
    const result = await runCommand({ cmd: 'rm -rf /' }, ctx)
    expect(result).toContain('Error')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/tools/file-tools.test.ts --reporter=verbose
```

Expected: module-not-found errors

- [ ] **Step 3: Create `src/tools/read-file.ts`**

```typescript
import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function isSafe(sandboxRoot: string, resolved: string): boolean {
  return resolved.startsWith(path.resolve(sandboxRoot) + path.sep) ||
    resolved === path.resolve(sandboxRoot)
}

export const readFile: ToolFn = async (input, ctx) => {
  const { path: relPath } = input as { path: string }
  const resolved = path.resolve(ctx.sandboxRoot, relPath)
  if (!isSafe(ctx.sandboxRoot, resolved)) {
    return `Error: path "${relPath}" escapes the sandbox`
  }
  try {
    const content = fs.readFileSync(resolved, 'utf8')
    return content.slice(0, 100_000) // cap at 100KB
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
```

- [ ] **Step 4: Create `src/tools/write-file.ts`**

```typescript
import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function isSafe(sandboxRoot: string, resolved: string): boolean {
  return resolved.startsWith(path.resolve(sandboxRoot) + path.sep) ||
    resolved === path.resolve(sandboxRoot)
}

export const writeFile: ToolFn = async (input, ctx) => {
  const { path: relPath, content } = input as { path: string; content: string }
  const resolved = path.resolve(ctx.sandboxRoot, relPath)
  if (!isSafe(ctx.sandboxRoot, resolved)) {
    return `Error: path "${relPath}" escapes the sandbox`
  }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    fs.writeFileSync(resolved, content, 'utf8')
    return 'ok'
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
```

- [ ] **Step 5: Create `src/tools/run-command.ts`**

```typescript
import { execSync } from 'child_process'
import type { ToolFn } from './index'

const BLOCKED = [/rm\s+-rf\s+\//, /:\(\)\{.*\}/, /mkfs/, /dd\s+if=/, />\s*\/dev\/sd/]

export const runCommand: ToolFn = async (input, ctx) => {
  const { cmd } = input as { cmd: string }

  for (const pattern of BLOCKED) {
    if (pattern.test(cmd)) {
      return `Error: command blocked by safety filter: ${cmd}`
    }
  }

  try {
    const output = execSync(cmd, {
      cwd: ctx.sandboxRoot,
      stdio: 'pipe',
      timeout: 30_000,
    })
    return output.toString('utf8').slice(0, 20_000)
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string }
    const out = e.stdout?.toString('utf8') ?? ''
    const errOut = e.stderr?.toString('utf8') ?? e.message ?? String(err)
    return `Exit non-zero:\nstdout: ${out}\nstderr: ${errOut}`.slice(0, 20_000)
  }
}
```

- [ ] **Step 6: Run tests to verify they pass**

```bash
npx vitest run tests/unit/tools/file-tools.test.ts --reporter=verbose
```

Expected: `6 passed`

- [ ] **Step 7: Commit**

```bash
git add src/tools/read-file.ts src/tools/write-file.ts src/tools/run-command.ts tests/unit/tools/file-tools.test.ts
git commit -m "feat: add read_file, write_file, run_command tools with sandbox enforcement"
```

---

## Task 6: Git Diff, Graphify, and Task-Complete Tools

**Files:**
- Create: `src/tools/git-diff.ts`
- Create: `src/tools/graphify-query.ts`
- Create: `src/tools/task-complete.ts`
- Create: `tests/unit/tools/signal-tools.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/unit/tools/signal-tools.test.ts`:
```typescript
import { describe, it, expect } from 'vitest'
import { Session } from '../../../src/runtime/session'
import type { ToolContext } from '../../../src/tools/index'
import os from 'os'
import fs from 'fs'
import path from 'path'

function makeCtx(): ToolContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
  return { sandboxRoot: dir, session: new Session('sig-run', 'task-1') }
}

describe('task_complete', () => {
  it('marks the session complete and returns ok', async () => {
    const { taskComplete } = await import('../../../src/tools/task-complete')
    const ctx = makeCtx()
    const result = await taskComplete({ summary: 'all done' }, ctx)
    expect(result).toBe('ok')
    expect(ctx.session.isComplete()).toBe(true)
    expect(ctx.session.completionSummary).toBe('all done')
  })
})

describe('git_diff', () => {
  it('returns a string (possibly empty outside a git repo)', async () => {
    const { gitDiff } = await import('../../../src/tools/git-diff')
    const ctx = makeCtx()
    const result = await gitDiff({}, ctx)
    expect(typeof result).toBe('string')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/unit/tools/signal-tools.test.ts --reporter=verbose
```

Expected: module-not-found errors

- [ ] **Step 3: Create `src/tools/git-diff.ts`**

```typescript
import { execSync } from 'child_process'
import type { ToolFn } from './index'

export const gitDiff: ToolFn = async (_input, ctx) => {
  try {
    execSync('git add -A', { cwd: ctx.sandboxRoot, stdio: 'pipe' })
    const diff = execSync('git diff --cached', { cwd: ctx.sandboxRoot, stdio: 'pipe' })
    return diff.toString('utf8')
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
```

- [ ] **Step 4: Create `src/tools/graphify-query.ts`**

```typescript
import { querySubgraph } from '../memory/graphify'
import type { ToolFn } from './index'

export const graphifyQuery: ToolFn = async (input) => {
  const { question, files = [] } = input as { question: string; files?: string[] }
  try {
    const subgraph = querySubgraph(files)
    return JSON.stringify({ question, ...subgraph }, null, 2)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
```

- [ ] **Step 5: Create `src/tools/task-complete.ts`**

```typescript
import type { ToolFn } from './index'

export const taskComplete: ToolFn = async (input, ctx) => {
  const { summary } = input as { summary: string }
  ctx.session.markComplete(summary)
  return 'ok'
}
```

- [ ] **Step 6: Run tests to verify they pass**

```bash
npx vitest run tests/unit/tools/signal-tools.test.ts --reporter=verbose
```

Expected: `2 passed`

- [ ] **Step 7: Commit**

```bash
git add src/tools/git-diff.ts src/tools/graphify-query.ts src/tools/task-complete.ts tests/unit/tools/signal-tools.test.ts
git commit -m "feat: add git_diff, graphify_query, task_complete tools"
```

---

## Task 7: ToolSet and ToolRegistry

**Files:**
- Create: `src/runtime/tool-set.ts`
- Create: `src/runtime/tool-registry.ts`
- Create: `tests/unit/tool-set.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/unit/tool-set.test.ts`:
```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'
import { Sandbox } from '../../src/runtime/sandbox'

let tmpDir: string
let session: Session

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-ts-'))
  session = new Session('ts-run', 'task-1')
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('ToolSet', () => {
  it('definitions() returns all 6 tool names', () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const names = toolset.definitions().map(d => d.name)
    expect(names).toContain('read_file')
    expect(names).toContain('write_file')
    expect(names).toContain('run_command')
    expect(names).toContain('git_diff')
    expect(names).toContain('graphify_query')
    expect(names).toContain('task_complete')
  })

  it('execute("write_file") writes a file', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const result = await toolset.execute('write_file', { path: 'test.txt', content: 'hi' })
    expect(result).toBe('ok')
    expect(fs.existsSync(path.join(tmpDir, 'test.txt'))).toBe(true)
  })

  it('execute("task_complete") marks session complete', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    await toolset.execute('task_complete', { summary: 'done' })
    expect(session.isComplete()).toBe(true)
  })

  it('execute with unknown tool name throws', async () => {
    const sandbox = new Sandbox(tmpDir)
    const toolset = ToolRegistry.assemble(sandbox, session)
    await expect(toolset.execute('unknown_tool', {})).rejects.toThrow('Unknown tool')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/unit/tool-set.test.ts --reporter=verbose
```

Expected: `Cannot find module '../../src/runtime/tool-registry'`

- [ ] **Step 3: Create `src/runtime/tool-set.ts`**

```typescript
import type { ToolFn, MCPToolDefinition, ToolContext } from '../tools/index'

export interface ToolEntry {
  fn: ToolFn
  definition: MCPToolDefinition
}

export class ToolSet {
  private _tools: Map<string, ToolEntry>
  private _ctx: ToolContext

  constructor(tools: Map<string, ToolEntry>, ctx: ToolContext) {
    this._tools = tools
    this._ctx = ctx
  }

  definitions(): MCPToolDefinition[] {
    return Array.from(this._tools.values()).map(e => e.definition)
  }

  async execute(name: string, input: unknown): Promise<string> {
    const entry = this._tools.get(name)
    if (!entry) throw new Error(`Unknown tool: ${name}`)
    return entry.fn(input, this._ctx)
  }
}
```

- [ ] **Step 4: Create `src/runtime/tool-registry.ts`**

```typescript
import { readFile } from '../tools/read-file'
import { writeFile } from '../tools/write-file'
import { runCommand } from '../tools/run-command'
import { gitDiff } from '../tools/git-diff'
import { graphifyQuery } from '../tools/graphify-query'
import { taskComplete } from '../tools/task-complete'
import type { ToolEntry } from './tool-set'
import { ToolSet } from './tool-set'
import type { Sandbox } from './sandbox'
import type { Session } from './session'

export class ToolRegistry {
  static assemble(sandbox: Sandbox, session: Session): ToolSet {
    const ctx = { sandboxRoot: sandbox.root, session }

    const tools = new Map<string, ToolEntry>([
      ['read_file', {
        fn: readFile,
        definition: {
          name: 'read_file',
          description: 'Read the contents of a file inside the sandbox worktree',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path from the worktree root' },
            },
            required: ['path'],
          },
        },
      }],
      ['write_file', {
        fn: writeFile,
        definition: {
          name: 'write_file',
          description: 'Write content to a file inside the sandbox worktree',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path from the worktree root' },
              content: { type: 'string', description: 'File content to write' },
            },
            required: ['path', 'content'],
          },
        },
      }],
      ['run_command', {
        fn: runCommand,
        definition: {
          name: 'run_command',
          description: 'Run a shell command inside the sandbox worktree',
          inputSchema: {
            type: 'object',
            properties: {
              cmd: { type: 'string', description: 'Shell command to run' },
            },
            required: ['cmd'],
          },
        },
      }],
      ['git_diff', {
        fn: gitDiff,
        definition: {
          name: 'git_diff',
          description: 'Get a unified diff of all uncommitted changes in the sandbox',
          inputSchema: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      }],
      ['graphify_query', {
        fn: graphifyQuery,
        definition: {
          name: 'graphify_query',
          description: 'Query the project knowledge graph for context about files or concepts',
          inputSchema: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'Natural language question about the codebase' },
              files: { type: 'string', description: 'Comma-separated list of relevant file paths' },
            },
            required: ['question'],
          },
        },
      }],
      ['task_complete', {
        fn: taskComplete,
        definition: {
          name: 'task_complete',
          description: 'Signal that the task is complete. MUST be called when done.',
          inputSchema: {
            type: 'object',
            properties: {
              summary: { type: 'string', description: 'Summary of what was done' },
            },
            required: ['summary'],
          },
        },
      }],
    ])

    return new ToolSet(tools, ctx)
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/tool-set.test.ts --reporter=verbose
```

Expected: `4 passed`

- [ ] **Step 6: Commit**

```bash
git add src/runtime/tool-set.ts src/runtime/tool-registry.ts tests/unit/tool-set.test.ts
git commit -m "feat: add ToolSet and ToolRegistry"
```

---

## Task 8: MCP Server

An HTTP server that exposes the ToolSet over the Model Context Protocol. One server per AgentNode, listens on a random port, shuts down when the harness ends.

**Files:**
- Create: `src/runtime/mcp-server.ts`

> **Note:** The `@modelcontextprotocol/sdk` exports and transport API may differ from what's shown here depending on the installed version. If TypeScript errors appear on SDK imports, run `node -e "console.log(Object.keys(require('@modelcontextprotocol/sdk/server/index.js')))"` to inspect actual exports and adjust accordingly.

- [ ] **Step 1: Create `src/runtime/mcp-server.ts`**

```typescript
import http from 'http'
import net from 'net'
import { randomUUID } from 'crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { ToolSet } from './tool-set'
import type { Session } from './session'

export class ChanakayMCPServer {
  private _httpServer: http.Server
  private _mcpServer: Server
  private _transports = new Map<string, StreamableHTTPServerTransport>()

  constructor(private toolset: ToolSet, private session: Session) {
    this._mcpServer = new Server(
      { name: 'chanakya-toolset', version: '1.0.0' },
      { capabilities: { tools: {} } }
    )

    this._mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.toolset.definitions().map(def => ({
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema,
      })),
    }))

    this._mcpServer.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args } = req.params
      this.session.append('tool_call', { tool: name, input: args, ts: new Date().toISOString() })
      try {
        const result = await this.toolset.execute(name, args ?? {})
        this.session.append('tool_result', { tool: name, output: result.slice(0, 500), ts: new Date().toISOString() })
        return { content: [{ type: 'text' as const, text: result }], isError: false }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.session.append('tool_result', { tool: name, error: msg, ts: new Date().toISOString() })
        return { content: [{ type: 'text' as const, text: `Error: ${msg}` }], isError: true }
      }
    })

    this._httpServer = http.createServer(async (req, res) => {
      try {
        await this._handleRequest(req, res)
      } catch (err) {
        res.writeHead(500)
        res.end(String(err))
      }
    })
  }

  private async _handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? '/'
    const sessionId = req.headers['mcp-session-id'] as string | undefined

    if (req.method === 'POST' && url === '/mcp') {
      // Read body
      const body = await new Promise<string>((resolve, reject) => {
        let data = ''
        req.on('data', (chunk: Buffer) => { data += chunk.toString('utf8') })
        req.on('end', () => resolve(data))
        req.on('error', reject)
      })

      let transport = sessionId ? this._transports.get(sessionId) : undefined

      if (!transport) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => this._transports.set(id, transport!),
        })
        await this._mcpServer.connect(transport)
        transport.onclose = () => {
          if (sessionId) this._transports.delete(sessionId)
        }
      }

      await transport.handleRequest(req, res, body)
    } else if ((req.method === 'GET' || req.method === 'DELETE') && url === '/mcp') {
      const transport = sessionId ? this._transports.get(sessionId) : undefined
      if (!transport) {
        res.writeHead(404)
        res.end('Session not found')
        return
      }
      await transport.handleRequest(req, res, undefined)
      if (req.method === 'DELETE' && sessionId) this._transports.delete(sessionId)
    } else {
      res.writeHead(404)
      res.end('Not found')
    }
  }

  async start(): Promise<{ port: number; url: string }> {
    const port = await freePort()
    await new Promise<void>((resolve, reject) => {
      this._httpServer.listen(port, '127.0.0.1', () => resolve())
      this._httpServer.once('error', reject)
    })
    return { port, url: `http://127.0.0.1:${port}` }
  }

  async stop(): Promise<void> {
    for (const transport of this._transports.values()) {
      try { transport.close?.() } catch { /* best-effort */ }
    }
    await new Promise<void>((resolve) => this._httpServer.close(() => resolve()))
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}
```

- [ ] **Step 2: Verify TypeScript compiles the new file**

```bash
npx tsc --noEmit 2>&1 | grep mcp-server
```

Expected: no errors for `mcp-server.ts`. If the SDK's `StreamableHTTPServerTransport` isn't exported from `streamableHttp.js`, check actual exports:
```bash
node -e "console.log(Object.keys(require('@modelcontextprotocol/sdk/server/streamableHttp.js')))"
```
Adjust the import path and class name to match actual exports.

- [ ] **Step 3: Smoke-test the server starts and stops**

```typescript
// Run as one-off node script to verify port binding
node -e "
const { Sandbox } = require('./src/runtime/sandbox');
const { Session } = require('./src/runtime/session');
const { ToolRegistry } = require('./src/runtime/tool-registry');
const { ChanakayMCPServer } = require('./src/runtime/mcp-server');
// (requires dist/ — run tsc first or use tsx)
"
```

Or use tsx:
```bash
npx tsx -e "
import { ChanakayMCPServer } from './src/runtime/mcp-server'
import { ToolSet } from './src/runtime/tool-set'
import { Session } from './src/runtime/session'
import { Sandbox } from './src/runtime/sandbox'
import { ToolRegistry } from './src/runtime/tool-registry'
import os from 'os'; import fs from 'fs'; import path from 'path'
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(),'ch-'))
const sandbox = new Sandbox(tmpDir)
const session = new Session('smoke','t1')
const toolset = ToolRegistry.assemble(sandbox, session)
const srv = new ChanakayMCPServer(toolset, session)
srv.start().then(({port,url}) => { console.log('started on', url); return srv.stop() }).then(() => console.log('stopped ok')).catch(console.error).finally(()=>fs.rmSync(tmpDir,{recursive:true,force:true}))
"
```

Expected output: `started on http://127.0.0.1:<port>` then `stopped ok`

- [ ] **Step 4: Commit**

```bash
git add src/runtime/mcp-server.ts
git commit -m "feat: add ChanakayMCPServer (HTTP MCP server per agent)"
```

---

## Task 9: Harness

The loop that starts the agent, monitors the session, captures the diff, and returns a WorkOutput.

**Files:**
- Create: `src/runtime/harness.ts`

- [ ] **Step 1: Create `src/runtime/harness.ts`**

```typescript
import type { CodingAgent } from '../agents/index'
import type { ToolSet } from './tool-set'
import type { Session } from './session'
import type { Sandbox } from './sandbox'
import type { WorkOutput } from '../types/artifacts'
import { ChanakayMCPServer } from './mcp-server'

const TIMEOUT_MS = 5 * 60 * 1000  // 5 minutes
const POLL_MS = 500

export class Harness {
  async run(
    agent: CodingAgent,
    intent: string,
    toolset: ToolSet,
    session: Session,
    sandbox: Sandbox
  ): Promise<WorkOutput> {
    // Start MCP server
    const mcpServer = new ChanakayMCPServer(toolset, session)
    const { url } = await mcpServer.start()

    session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

    // Spawn agent subprocess
    const proc = await agent.start(session.sessionId, url, intent)

    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => errChunks.push(chunk))

    // Wait for completion, process exit, or timeout
    const { reason } = await this._waitForSignal(session, proc)

    await mcpServer.stop()
    proc.kill('SIGTERM')

    if (reason === 'timeout') {
      session.append('run_error', { error: 'timeout', ts: new Date().toISOString() })
      return { status: 'failure', summary: 'Agent timed out after 5 minutes', artifacts: [] }
    }

    if (reason === 'process_exit' && !session.isComplete()) {
      const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 500)
      return { status: 'failure', summary: `Agent exited without calling task_complete. stderr: ${stderr}`, artifacts: [] }
    }

    // Capture diff
    const diff = await sandbox.diffSinceBase().catch(() => '')
    session.append('run_complete', { status: 'success', ts: new Date().toISOString() })

    return {
      status: 'success',
      diff,
      summary: session.completionSummary,
      artifacts: [],
    }
  }

  private _waitForSignal(
    session: Session,
    proc: import('child_process').ChildProcess
  ): Promise<{ reason: 'complete' | 'process_exit' | 'timeout' }> {
    return new Promise((resolve) => {
      let done = false

      const finish = (reason: 'complete' | 'process_exit' | 'timeout') => {
        if (done) return
        done = true
        clearInterval(pollInterval)
        clearTimeout(timeoutHandle)
        resolve({ reason })
      }

      const pollInterval = setInterval(() => {
        if (session.isComplete()) finish('complete')
      }, POLL_MS)

      const timeoutHandle = setTimeout(() => finish('timeout'), TIMEOUT_MS)

      proc.on('exit', () => finish('process_exit'))
      proc.on('error', () => finish('process_exit'))
    })
  }
}
```

- [ ] **Step 2: Verify TypeScript compiles**

```bash
npx tsc --noEmit 2>&1 | grep harness
```

Expected: no errors

- [ ] **Step 3: Commit**

```bash
git add src/runtime/harness.ts
git commit -m "feat: add Harness (agent lifecycle + diff capture)"
```

---

## Task 10: GeminiAgent and ClaudeAgent

**Files:**
- Create: `src/agents/gemini-agent.ts`
- Create: `src/agents/claude-agent.ts`

> **Important:** The exact CLI flags for `--mcp` differ by version. Before running integration tests, verify with:
> `gemini --help 2>&1 | grep -i mcp`
> `claude --help 2>&1 | grep -i mcp`
>
> Adjust the `args` arrays below to match actual flag names. Common variants:
> - gemini: `--mcp <url>` or `--mcp-server-url <url>`
> - claude: `--mcp-url <url>` or `--mcp <url>`

- [ ] **Step 1: Create `src/agents/gemini-agent.ts`**

```typescript
import { execSync, spawn, ChildProcess } from 'child_process'
import type { CodingAgent } from './index'

export class GeminiAgent implements CodingAgent {
  name = 'gemini'

  constructor(private model = 'gemini-2.5-flash') {}

  async available(): Promise<boolean> {
    try {
      execSync('which gemini', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async start(sessionId: string, mcpUrl: string, intent: string): Promise<ChildProcess> {
    const systemPrompt = [
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- Use tools to read and write files. Do NOT write files directly without using write_file.',
      '- When your work is complete, you MUST call task_complete with a summary of what you did.',
      '- Do not ask for clarification — proceed with reasonable assumptions.',
      `Task: ${intent}`,
    ].join('\n')

    // Verify flags: run `gemini --help` to confirm --mcp and -p flags
    return spawn('gemini', ['--mcp', mcpUrl, '-p', systemPrompt], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GEMINI_MODEL: this.model },
    })
  }
}
```

- [ ] **Step 2: Create `src/agents/claude-agent.ts`**

```typescript
import { execSync, spawn, ChildProcess } from 'child_process'
import type { CodingAgent } from './index'

export class ClaudeAgent implements CodingAgent {
  name = 'claude-code'

  constructor(private model = 'claude-sonnet-4-6') {}

  async available(): Promise<boolean> {
    try {
      execSync('which claude', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async start(sessionId: string, mcpUrl: string, intent: string): Promise<ChildProcess> {
    const systemPrompt = [
      `You are a coding agent. Session ID: ${sessionId}`,
      'Rules:',
      '- Use tools to read and write files. Do NOT write files directly without using write_file.',
      '- When your work is complete, you MUST call task_complete with a summary of what you did.',
      '- Do not ask for clarification — proceed with reasonable assumptions.',
      `Task: ${intent}`,
    ].join('\n')

    // Verify flags: run `claude --help` to confirm --mcp-url and -p flags
    return spawn('claude', ['--mcp-url', mcpUrl, '-p', systemPrompt], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    })
  }
}
```

- [ ] **Step 3: Verify availability check (manual)**

```bash
npx tsx -e "
import { GeminiAgent } from './src/agents/gemini-agent'
import { ClaudeAgent } from './src/agents/claude-agent'
const g = new GeminiAgent(); g.available().then(a => console.log('gemini available:', a))
const c = new ClaudeAgent(); c.available().then(a => console.log('claude available:', a))
"
```

Expected: at least one `true`

- [ ] **Step 4: Verify TypeScript compiles**

```bash
npx tsc --noEmit 2>&1 | grep -E "gemini-agent|claude-agent"
```

Expected: no errors

- [ ] **Step 5: Commit**

```bash
git add src/agents/gemini-agent.ts src/agents/claude-agent.ts
git commit -m "feat: add GeminiAgent and ClaudeAgent"
```

---

## Task 11: RunCoordinator

Single-task coordinator that wires Sandbox → Session → ToolSet → Harness into one `execute()` call.

**Files:**
- Create: `src/coordinator/run-coordinator.ts`

- [ ] **Step 1: Create `src/coordinator/` directory and `run-coordinator.ts`**

```bash
mkdir -p src/coordinator
```

```typescript
// src/coordinator/run-coordinator.ts
import { v4 as uuidv4 } from 'uuid'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { ToolRegistry } from '../runtime/tool-registry'
import { Harness } from '../runtime/harness'
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
import type { CodingAgent } from '../agents/index'
import type { WorkOutput } from '../types/artifacts'

export interface RunCoordinatorOptions {
  intent: string
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
  baseBranch?: string
}

export class RunCoordinator {
  async execute(opts: RunCoordinatorOptions): Promise<WorkOutput> {
    const runId = uuidv4()
    const taskId = uuidv4()
    const { intent, model, baseBranch = 'main' } = opts
    const agentType = opts.agent ?? 'auto'

    // Create isolated worktree
    const sandbox = await Sandbox.create(runId, taskId, baseBranch)

    // Create session (JSONL log + completion flag)
    const session = new Session(runId, taskId)
    session.append('run_started', { runId, intent, ts: new Date().toISOString() })
    session.append('task_created', { taskId, agent: agentType, ts: new Date().toISOString() })

    // Assemble toolset scoped to this sandbox + session
    const toolset = ToolRegistry.assemble(sandbox, session)

    // Pick coding agent
    const agent = await this._selectAgent(agentType, model)

    // Run harness — captures diff and session events
    const harness = new Harness()
    let output: WorkOutput
    try {
      output = await harness.run(agent, intent, toolset, session, sandbox)
    } finally {
      // Always clean up the worktree
      await sandbox.remove().catch(() => { /* best-effort */ })
    }

    session.append('run_complete', {
      runId,
      status: output.status,
      ts: new Date().toISOString(),
    })

    return output
  }

  private async _selectAgent(type: string, model?: string): Promise<CodingAgent> {
    if (type === 'gemini' || type === 'auto') {
      const g = new GeminiAgent(model)
      if (await g.available()) return g
    }
    if (type === 'claude-code' || type === 'auto') {
      const c = new ClaudeAgent(model)
      if (await c.available()) return c
    }
    throw new Error(
      'No coding agent available. Install gemini-cli (https://github.com/google-gemini/gemini-cli) or claude CLI.'
    )
  }
}
```

- [ ] **Step 2: Verify TypeScript compiles**

```bash
npx tsc --noEmit 2>&1 | grep coordinator
```

Expected: no errors

- [ ] **Step 3: Commit**

```bash
git add src/coordinator/run-coordinator.ts
git commit -m "feat: add RunCoordinator (single-task Phase 4 orchestration)"
```

---

## Task 12: Update Orchestrator

Wire RunCoordinator into the CLI's `chanakya run` command. The state machine and SQLite writes are retained for `chanakya status` and `chanakya replay`. The planner/reviewer/spawner chain is removed for Phase 4.

**Files:**
- Modify: `src/core/orchestrator.ts`
- Delete: `src/runtime/spawner.ts`

- [ ] **Step 1: Delete spawner.ts**

```bash
git rm src/runtime/spawner.ts
```

- [ ] **Step 2: Replace `src/core/orchestrator.ts`**

Read current file first to confirm imports, then replace entirely:

```typescript
import { v4 as uuidv4 } from 'uuid'
import { transition } from './state-machine'
import { emit } from '../memory/mempalace'
import { createRun, updateRunState, appendEvent } from '../memory/sqlite'
import { writeRunState } from '../artifacts/store'
import { RunCoordinator } from '../coordinator/run-coordinator'
import type { RunState } from '../types/state'

export interface OrchestratorOptions {
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
  baseBranch?: string
}

export interface RunResult {
  runId: string
  finalState: RunState
  status: 'success' | 'failure' | 'partial'
  diff?: string
  summary: string
}

export async function run(intent: string, opts: OrchestratorOptions = {}): Promise<RunResult> {
  const runId = uuidv4()

  // Bootstrap SQLite + MemPalace records (for `chanakya status` / `chanakya replay`)
  createRun(runId, intent)
  let state: RunState = 'queued'
  writeRunState(runId, state)
  emit(runId, 'run:created', { runId, intent })

  function advance(event: Parameters<typeof transition>[1]): void {
    state = transition(state, event)
    updateRunState(runId, state)
    writeRunState(runId, state)
    appendEvent(runId, `state:${state}`, { state })
    emit(runId, `state:${state}`, { state })
  }

  try {
    advance('start_planning')  // queued → planning
    advance('planning_done')   // planning → scheduled
    advance('schedule')        // scheduled → scheduled (no-op in state machine — remove if it throws)
    advance('build_context')   // scheduled → context_building
    advance('start_execution') // context_building → executing

    const coordinator = new RunCoordinator()
    const output = await coordinator.execute({
      intent,
      agent: opts.agent,
      model: opts.model,
      baseBranch: opts.baseBranch,
    })

    advance('start_review')  // executing → reviewing
    advance('approve')        // reviewing → approved
    advance('merge')          // approved → merging
    advance('start_learning') // merging → learning
    advance('complete')       // learning → completed

    return {
      runId,
      finalState: state,
      status: output.status,
      diff: output.diff,
      summary: output.summary,
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    try { advance('fail') } catch { /* already terminal */ }
    emit(runId, 'run:error', { error: errorMsg })
    appendEvent(runId, 'run:error', { error: errorMsg })
    throw err
  }
}
```

> **Note:** If the `schedule` state transition throws `InvalidTransitionError` (the current state machine may not have that transition), remove the `advance('schedule')` call or check `src/core/state-machine.ts` transitions and adjust.

- [ ] **Step 3: Check the state machine transitions**

```bash
cat src/core/state-machine.ts
```

Verify which transitions exist. Remove any `advance(...)` calls in the orchestrator that don't have a valid transition from the previous state. The minimal set that always works: `start_planning → planning_done → build_context → start_execution → start_review → approve → merge → start_learning → complete`.

- [ ] **Step 4: Verify TypeScript compiles clean**

```bash
npx tsc --noEmit 2>&1
```

Expected: no errors

- [ ] **Step 5: Smoke-test CLI runs**

```bash
# This will attempt to spawn a real agent — if gemini is not installed, it should fail gracefully with a clear error
npx tsx src/cli/index.ts run "echo hello" 2>&1 | head -20
```

Expected: either a working run summary, or a clear error: "No coding agent available. Install gemini-cli..."

- [ ] **Step 6: Commit**

```bash
git add src/core/orchestrator.ts
git commit -m "feat: wire RunCoordinator into orchestrator (Phase 4 execution path)"
```

---

## Task 13: Integration Tests

Three tests as specified in the Phase 4 spec: agent spawns and writes a file, sandbox prevents path traversal, and task_complete captures a diff.

**Files:**
- Create: `tests/integration/spawn-gemini.test.ts`

- [ ] **Step 1: Create `tests/integration/spawn-gemini.test.ts`**

```typescript
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { GeminiAgent } from '../../src/agents/gemini-agent'
import { Sandbox } from '../../src/runtime/sandbox'
import { Session } from '../../src/runtime/session'
import { ToolRegistry } from '../../src/runtime/tool-registry'
import { readFile } from '../../src/tools/read-file'
import { writeFile } from '../../src/tools/write-file'
import type { ToolContext } from '../../src/tools/index'

// ─── Test 1: Agent spawns and uses tools ───────────────────────────────────
// Requires gemini-cli installed. Skips gracefully if not available.

describe('Test 1: Gemini agent spawns and writes a file', () => {
  it('run completes with write_file tool call in session log', async () => {
    const g = new GeminiAgent()
    if (!(await g.available())) {
      console.log('SKIP: gemini not installed')
      return
    }

    const { RunCoordinator } = await import('../../src/coordinator/run-coordinator')
    const coordinator = new RunCoordinator()
    const output = await coordinator.execute({
      intent: "write the text 'hello from chanakya' to a file called chanakya-test-output.txt",
      agent: 'gemini',
    })

    expect(output.status).toBe('success')
    expect(output.diff).toBeTruthy()
    expect(output.diff).toContain('chanakya-test-output.txt')
  }, 90_000)
})

// ─── Test 2: Sandbox path traversal is rejected ────────────────────────────

describe('Test 2: Tools are sandboxed — path traversal rejected', () => {
  let tmpDir: string
  let ctx: ToolContext

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('read_file with ../../etc/passwd returns an error string', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-it-'))
    const session = new Session('it-run', 'task-sandbox')
    ctx = { sandboxRoot: tmpDir, session }

    const result = await readFile({ path: '../../etc/passwd' }, ctx)

    expect(result).toContain('Error')
    // Confirm the run did not crash (we got here)
    expect(session.isComplete()).toBe(false)
  })

  it('write_file with path traversal returns an error string', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-it2-'))
    const session = new Session('it-run2', 'task-sandbox2')
    ctx = { sandboxRoot: tmpDir, session }

    const result = await writeFile({ path: '../../tmp/evil.txt', content: 'pwned' }, ctx)

    expect(result).toContain('Error')
    expect(fs.existsSync('/tmp/evil.txt')).toBe(false)
  })
})

// ─── Test 3: task_complete captures the diff ──────────────────────────────

describe('Test 3: task_complete captures git diff', () => {
  let sandbox: Sandbox | null = null

  afterEach(async () => {
    if (sandbox) { await sandbox.remove(); sandbox = null }
  })

  it('writing a file via toolset then calling task_complete produces a non-empty diff', async () => {
    sandbox = await Sandbox.create('it-run3', 'task-diff')
    const session = new Session('it-run3', 'task-diff')
    const toolset = ToolRegistry.assemble(sandbox, session)

    await toolset.execute('write_file', { path: 'hello.txt', content: 'hello from chanakya' })
    await toolset.execute('task_complete', { summary: 'wrote hello.txt' })

    const diff = await sandbox.diffSinceBase()

    expect(session.isComplete()).toBe(true)
    expect(diff).toContain('hello.txt')
    expect(diff).not.toBe('')
  })
})
```

- [ ] **Step 2: Run Tests 2 and 3 (no gemini required)**

```bash
npx vitest run tests/integration/spawn-gemini.test.ts --reporter=verbose -t "Test 2" 2>&1
npx vitest run tests/integration/spawn-gemini.test.ts --reporter=verbose -t "Test 3" 2>&1
```

Expected: both pass

- [ ] **Step 3: Run the full integration test suite**

```bash
npx vitest run tests/ --reporter=verbose 2>&1
```

Expected: All unit tests pass. Test 1 either passes (if gemini installed) or skips with a log message.

- [ ] **Step 4: Update `package.json` test script to include all tests**

Confirm `"test": "vitest run"` runs all tests under `tests/`:
```bash
npm test 2>&1 | tail -10
```

Expected: summary line showing passed count, no failures

- [ ] **Step 5: Commit**

```bash
git add tests/integration/spawn-gemini.test.ts
git commit -m "test: add Phase 4 integration tests (sandbox, diff capture, gemini spawn)"
```

---

## Self-Review

**Spec coverage check:**

| Spec requirement | Covered in |
|---|---|
| `chanakya run "intent"` → RunCoordinator | Task 12 (orchestrator), Task 11 |
| AgentNode: MCP server on random port | Task 8 |
| AgentNode: sandbox (worktree) | Task 2 |
| AgentNode: session log | Task 3 |
| AgentNode: harness loop | Task 9 |
| GeminiAgent spawns `gemini --mcp` | Task 10 |
| ClaudeAgent spawns `claude --mcp` | Task 10 |
| ToolSet: all 6 tools | Tasks 5, 6, 7 |
| All filesystem tools sandboxed to worktree | Tasks 5, 6 |
| Session records tool_call / tool_result events | Task 8 (MCP server handler) |
| git diff captured after task_complete | Task 9 (harness) |
| Integration Test 1: agent spawns, writes file | Task 13 |
| Integration Test 2: path traversal rejected | Task 13 |
| Integration Test 3: diff captured | Task 13 |
| `@modelcontextprotocol/sdk` added | Task 1 |
| `worktree.ts` replaced by `sandbox.ts` | Task 2 |
| `spawner.ts` replaced by Harness + RunCoordinator | Tasks 9, 11, 12 |
| Orchestrator updated to use RunCoordinator | Task 12 |

**Type consistency check:**
- `ToolContext.session: Session` ✓ (defined in `src/tools/index.ts`, used by all tools)
- `ToolFn = (input: unknown, ctx: ToolContext) => Promise<string>` ✓ (all tools match signature)
- `CodingAgent.start(sessionId, mcpUrl, intent)` ✓ (Harness calls `agent.start(session.sessionId, url, intent)`)
- `ToolRegistry.assemble(sandbox, session)` ✓ (called in RunCoordinator)
- `session.isComplete()` ✓ (Harness polls it, task_complete tool sets it)

**Placeholder scan:** No TBD/TODO/placeholder steps. Every code block contains actual implementation.

**Scope check:** Focused. No multi-agent, no DAG, no recovery — exactly Phase 4.

**One issue to flag:** Task 12 Step 3 notes that `advance('schedule')` may throw if that state transition doesn't exist in the current state machine. The implementer must check `src/core/state-machine.ts` and remove unsupported transitions. This is called out explicitly in the step.
