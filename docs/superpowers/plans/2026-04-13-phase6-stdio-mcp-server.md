# Phase 6: stdio MCP Server + PR-First Task Execution

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose chanakya as a stdio MCP server so any coding agent (Claude Code, Gemini, etc.) can call `spawn_agent`, `spawn_agents_parallel`, and `spawn_reviewer` to run sub-agents in isolated worktrees that deliver results as PRs.

**Architecture:** A new `ChanakayaStdioServer` class wraps the existing Harness+Sandbox+Session runtime and exposes 5 MCP tools over stdin/stdout. Each task runs in its own git worktree, commits on completion, pushes the branch, and creates a PR via `gh`. No coordinator sandbox — each task is fully independent.

**Tech Stack:** `@modelcontextprotocol/sdk` (StdioServerTransport), `gh` CLI for PR creation, existing Harness/Sandbox/Session/GeminiAgent/ClaudeAgent, `better-sqlite3` for task tracking.

---

## File Map

| Action | File | Responsibility |
|--------|------|----------------|
| Modify | `src/runtime/sandbox.ts` | Add `push(remote?)` and `createPR(title, body)` |
| Create | `src/runtime/chanakya-stdio-server.ts` | stdio MCP server, 5 coordination tools |
| Create | `src/cli/commands/serve.ts` | `chanakya serve --stdio` command |
| Modify | `src/cli/index.ts` | Register serve command |
| Create | `tests/unit/chanakya-stdio-server.test.ts` | Unit tests for stdio server tools |
| Create | `tests/integration/spawn-via-stdio.test.ts` | Integration test (skipped if gh not auth'd) |

---

## Task 1: Sandbox.push() and Sandbox.createPR()

**Files:**
- Modify: `src/runtime/sandbox.ts`
- Test: `tests/unit/sandbox.test.ts` (add to existing file)

- [ ] **Step 1: Add failing tests for push() and createPR()**

Open `tests/unit/sandbox.test.ts` and add at the end of the file:

```typescript
describe('Sandbox.push()', () => {
  it('calls git push with the branch name', async () => {
    const sb = new Sandbox('/fake/root', 'chanakya/run/task', 'main')
    const calls: string[][] = []
    vi.spyOn(child_process, 'execFileSync').mockImplementation((...args: unknown[]) => {
      calls.push(args as string[])
      return Buffer.from('')
    })
    await sb.push()
    expect(calls).toContainEqual(['git', ['push', 'origin', 'chanakya/run/task'], expect.anything()])
    vi.restoreAllMocks()
  })
})

describe('Sandbox.createPR()', () => {
  it('calls gh pr create and returns trimmed URL', async () => {
    const sb = new Sandbox('/fake/root', 'chanakya/run/task', 'main')
    vi.spyOn(child_process, 'execFileSync').mockReturnValue(
      Buffer.from('https://github.com/org/repo/pull/42\n')
    )
    const url = await sb.createPR('test title', 'test body')
    expect(url).toBe('https://github.com/org/repo/pull/42')
    vi.restoreAllMocks()
  })
})
```

- [ ] **Step 2: Check that the import for child_process exists at the top of sandbox.test.ts**

If `import * as child_process from 'child_process'` is not already there, check what is imported. The tests mock `execFileSync` — ensure the spy targets the right import. If `execFileSync` is imported directly in sandbox.ts (it is: `import { execSync, execFileSync } from 'child_process'`), use `vi.spyOn` on the module:

```typescript
import * as child_process from 'child_process'
```

Add this import at the top of `tests/unit/sandbox.test.ts` if not present.

- [ ] **Step 3: Run failing tests**

```bash
npx vitest run tests/unit/sandbox.test.ts 2>&1 | tail -20
```

Expected: tests fail with "sb.push is not a function" and "sb.createPR is not a function".

- [ ] **Step 4: Implement push() and createPR() in sandbox.ts**

Add these two methods to the `Sandbox` class after `commitAll()`:

```typescript
async push(remote = 'origin'): Promise<void> {
  execFileSync('git', ['push', remote, this.branch], { cwd: this.root, stdio: 'pipe' })
}

async createPR(title: string, body: string): Promise<string> {
  const result = execFileSync(
    'gh', ['pr', 'create', '--title', title, '--body', body, '--head', this.branch],
    { cwd: this.root, stdio: 'pipe' }
  )
  return result.toString('utf8').trim()
}
```

- [ ] **Step 5: Run sandbox tests**

```bash
npx vitest run tests/unit/sandbox.test.ts 2>&1 | tail -20
```

Expected: all sandbox tests pass.

- [ ] **Step 6: Run full test suite**

```bash
npm test 2>&1 | tail -8
```

Expected: 80 passed.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/sandbox.ts tests/unit/sandbox.test.ts
git commit -m "feat(sandbox): add push() and createPR() methods"
```

---

## Task 2: ChanakayaStdioServer — coordination MCP server

**Files:**
- Create: `src/runtime/chanakya-stdio-server.ts`
- Test: `tests/unit/chanakya-stdio-server.test.ts`

- [ ] **Step 1: Write failing unit tests**

Create `tests/unit/chanakya-stdio-server.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ChanakayaStdioServer } from '../../src/runtime/chanakya-stdio-server'

// Mock Harness so tests don't spawn real agents
vi.mock('../../src/runtime/harness', () => ({
  Harness: vi.fn().mockImplementation(() => ({
    run: vi.fn().mockResolvedValue({
      status: 'success',
      diff: 'diff --git a/test.txt...',
      summary: 'wrote test.txt',
      artifacts: [],
    }),
  })),
}))

// Mock Sandbox
vi.mock('../../src/runtime/sandbox', () => ({
  Sandbox: {
    create: vi.fn().mockResolvedValue({
      root: '/fake/worktree',
      branch: 'chanakya/run-1/task-1',
      diffSinceBase: vi.fn().mockResolvedValue('diff --git a/test.txt...'),
      commitAll: vi.fn().mockResolvedValue(undefined),
      push: vi.fn().mockResolvedValue(undefined),
      createPR: vi.fn().mockResolvedValue('https://github.com/org/repo/pull/1'),
      remove: vi.fn().mockResolvedValue(undefined),
    }),
  },
}))

// Mock GeminiAgent
vi.mock('../../src/agents/gemini-agent', () => ({
  GeminiAgent: vi.fn().mockImplementation(() => ({
    name: 'gemini',
    available: vi.fn().mockResolvedValue(true),
  })),
}))

describe('ChanakayaStdioServer', () => {
  let server: ChanakayaStdioServer

  beforeEach(() => {
    server = new ChanakayaStdioServer()
  })

  it('start_run returns a runId', async () => {
    const result = await server.handleTool('start_run', { intent: 'build a feature' })
    const parsed = JSON.parse(result)
    expect(parsed.runId).toBeTruthy()
    expect(typeof parsed.runId).toBe('string')
  })

  it('spawn_agent returns structured result with prUrl', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId, name: 'write-file', intent: 'write hello.txt' })
    )
    expect(result.taskId).toBeTruthy()
    expect(result.status).toBe('success')
    expect(result.prUrl).toBe('https://github.com/org/repo/pull/1')
    expect(result.diff).toBeTruthy()
    expect(result.summary).toBe('wrote test.txt')
    expect(Array.isArray(result.artifacts)).toBe(true)
  })

  it('spawn_agents_parallel returns array of results', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    const results = JSON.parse(
      await server.handleTool('spawn_agents_parallel', {
        runId,
        tasks: [
          { name: 'task-a', intent: 'do a' },
          { name: 'task-b', intent: 'do b' },
        ],
      })
    )
    expect(Array.isArray(results)).toBe(true)
    expect(results).toHaveLength(2)
    expect(results[0].status).toBe('success')
    expect(results[1].status).toBe('success')
  })

  it('get_run_status returns task list', async () => {
    const { runId } = JSON.parse(await server.handleTool('start_run', { intent: 'test' }))
    await server.handleTool('spawn_agent', { runId, name: 'task-1', intent: 'do something' })
    const status = JSON.parse(await server.handleTool('get_run_status', { runId }))
    expect(status.tasks).toHaveLength(1)
    expect(status.tasks[0].name).toBe('task-1')
    expect(status.tasks[0].status).toBe('success')
  })

  it('returns error result for unknown runId', async () => {
    const result = JSON.parse(
      await server.handleTool('spawn_agent', { runId: 'bad-id', name: 'x', intent: 'x' })
    )
    expect(result.status).toBe('failure')
    expect(result.error).toContain('run not found')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/chanakya-stdio-server.test.ts 2>&1 | tail -10
```

Expected: FAIL — "ChanakayaStdioServer is not a class / module not found".

- [ ] **Step 3: Create src/runtime/chanakya-stdio-server.ts**

```typescript
import { v4 as uuidv4 } from 'uuid'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Sandbox } from './sandbox'
import { Session } from './session'
import { Harness } from './harness'
import { ToolRegistry } from './tool-registry'
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
import { createRun } from '../memory/sqlite'
import type { CodingAgent } from '../agents/index'

interface TaskRecord {
  taskId: string
  name: string
  status: 'running' | 'success' | 'failure'
  prUrl?: string
  diff?: string
  summary?: string
  artifacts?: string[]
  error?: string
}

interface RunContext {
  intent: string
  baseBranch: string
  tasks: Map<string, TaskRecord>
}

export interface SpawnAgentResult {
  taskId: string
  status: 'success' | 'failure'
  prUrl?: string
  diff: string
  summary: string
  artifacts: string[]
  error?: string
}

export class ChanakayaStdioServer {
  private _runs = new Map<string, RunContext>()

  /** Called by tests and internally by serve(). Handles one tool call. */
  async handleTool(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'start_run':     return this._startRun(input)
      case 'spawn_agent':   return this._spawnAgent(input)
      case 'spawn_agents_parallel': return this._spawnAgentsParallel(input)
      case 'spawn_reviewer': return this._spawnReviewer(input)
      case 'get_run_status': return this._getRunStatus(input)
      default: return JSON.stringify({ error: `unknown tool: ${name}` })
    }
  }

  /** Start the stdio MCP server. Reads from stdin, writes to stdout. Blocks until stdin closes. */
  async serve(): Promise<void> {
    const server = new Server(
      { name: 'chanakya', version: '1.0.0' },
      { capabilities: { tools: {} } }
    )

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFINITIONS }))

    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args } = req.params
      const result = await this.handleTool(name, (args ?? {}) as Record<string, unknown>)
      return { content: [{ type: 'text' as const, text: result }], isError: false }
    })

    const transport = new StdioServerTransport()
    await server.connect(transport)
  }

  private _startRun(input: Record<string, unknown>): string {
    const runId = uuidv4()
    const intent = String(input.intent ?? '')
    const baseBranch = String(input.baseBranch ?? 'main')
    this._runs.set(runId, { intent, baseBranch, tasks: new Map() })
    createRun(runId, intent)
    return JSON.stringify({ runId })
  }

  private async _spawnAgent(input: Record<string, unknown>): Promise<string> {
    const { runId, name, intent, agent: agentType = 'auto' } = input as {
      runId: string; name: string; intent: string; agent?: string
    }

    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, diff: '', summary: '', artifacts: [] })

    const taskId = uuidv4()
    const record: TaskRecord = { taskId, name, status: 'running' }
    run.tasks.set(taskId, record)

    try {
      const result = await this._runOneTask(runId, taskId, name, intent, String(agentType), run.baseBranch)
      record.status = result.status
      record.prUrl = result.prUrl
      record.diff = result.diff
      record.summary = result.summary
      record.artifacts = result.artifacts
      record.error = result.error
      return JSON.stringify(result)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      record.status = 'failure'
      record.error = error
      return JSON.stringify({ taskId, status: 'failure', diff: '', summary: '', artifacts: [], error })
    }
  }

  private async _spawnAgentsParallel(input: Record<string, unknown>): Promise<string> {
    const { runId, tasks } = input as {
      runId: string
      tasks: Array<{ name: string; intent: string; agent?: string }>
    }

    const results = await Promise.all(
      tasks.map(t =>
        this._spawnAgent({ runId, name: t.name, intent: t.intent, agent: t.agent ?? 'auto' })
          .then(r => JSON.parse(r) as SpawnAgentResult)
      )
    )
    return JSON.stringify(results)
  }

  private async _spawnReviewer(input: Record<string, unknown>): Promise<string> {
    const { runId, prUrl, criteria = '' } = input as {
      runId: string; prUrl: string; criteria?: string
    }

    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })

    const taskId = uuidv4()
    const reviewIntent = [
      `Review the pull request at: ${prUrl}`,
      `Use 'gh pr diff ${prUrl}' to read the changes.`,
      criteria ? `Review criteria: ${criteria}` : '',
      `When done, call task_complete with a JSON summary: {"approved": true/false, "comments": ["..."]}`,
    ].filter(Boolean).join('\n')

    const record: TaskRecord = { taskId, name: `review-${taskId.slice(0, 8)}`, status: 'running' }
    run.tasks.set(taskId, record)

    try {
      const result = await this._runOneTask(runId, taskId, record.name, reviewIntent, 'auto', run.baseBranch)
      record.status = result.status

      // Parse approved/comments from summary
      let approved = false
      let comments: string[] = []
      try {
        const parsed = JSON.parse(result.summary)
        approved = Boolean(parsed.approved)
        comments = Array.isArray(parsed.comments) ? parsed.comments : []
      } catch {
        comments = [result.summary]
      }

      return JSON.stringify({ taskId, approved, comments, prUrl })
    } catch (err) {
      record.status = 'failure'
      return JSON.stringify({ taskId, approved: false, comments: [String(err)], prUrl })
    }
  }

  private _getRunStatus(input: Record<string, unknown>): string {
    const { runId } = input as { runId: string }
    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ error: 'run not found: ' + runId })

    const tasks = Array.from(run.tasks.values()).map(t => ({
      taskId: t.taskId,
      name: t.name,
      status: t.status,
      prUrl: t.prUrl,
    }))
    return JSON.stringify({ tasks })
  }

  private async _runOneTask(
    runId: string,
    taskId: string,
    name: string,
    intent: string,
    agentType: string,
    baseBranch: string
  ): Promise<SpawnAgentResult> {
    const sandbox = await Sandbox.create(runId, taskId, baseBranch)
    const session = new Session(runId, taskId)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const agent = await this._selectAgent(agentType)

    const harness = new Harness()
    const output = await harness.run(agent, toolset, session, sandbox, {
      runGoal: intent,
      taskName: name,
      taskId,
      taskIntent: intent,
    })

    if (output.status !== 'success') {
      await sandbox.remove().catch(() => {})
      return {
        taskId, status: 'failure',
        diff: '', summary: output.summary, artifacts: [],
        error: output.summary,
      }
    }

    await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
    const diff = await sandbox.diffSinceBase().catch(() => '')

    let prUrl: string | undefined
    try {
      await sandbox.push()
      prUrl = await sandbox.createPR(
        `chanakya: ${name}`,
        `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${output.summary}`
      )
    } catch (err) {
      // push/PR failure is non-fatal — return diff without prUrl
    }

    await sandbox.remove().catch(() => {})

    return {
      taskId,
      status: 'success',
      prUrl,
      diff,
      summary: output.summary,
      artifacts: output.artifacts ?? [],
    }
  }

  private async _selectAgent(type: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent()
      if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent()
      if (await c.available()) return c
    } else {
      const g = new GeminiAgent()
      if (await g.available()) return g
      const c = new ClaudeAgent()
      if (await c.available()) return c
    }
    throw new Error('No coding agent available. Install gemini-cli or claude CLI.')
  }
}

const TOOL_DEFINITIONS = [
  {
    name: 'start_run',
    description: 'Create a coordination context. Returns runId for all subsequent calls.',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: 'Overall goal of this run' },
        baseBranch: { type: 'string', description: 'Base branch for worktrees (default: main)' },
      },
      required: ['intent'],
    },
  },
  {
    name: 'spawn_agent',
    description: 'Spawn one sub-agent. Blocks until complete. Pushes branch and creates PR on success.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run ID from start_run' },
        name: { type: 'string', description: 'Short task name, used as PR branch suffix' },
        intent: { type: 'string', description: 'What the agent should do' },
        agent: { type: 'string', description: 'gemini | claude-code | auto (default: auto)' },
      },
      required: ['runId', 'name', 'intent'],
    },
  },
  {
    name: 'spawn_agents_parallel',
    description: 'Spawn N agents concurrently. Returns when all complete. Each gets its own PR.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run ID from start_run' },
        tasks: {
          type: 'array',
          description: 'Array of { name, intent, agent? }',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              intent: { type: 'string' },
              agent: { type: 'string' },
            },
            required: ['name', 'intent'],
          },
        },
      },
      required: ['runId', 'tasks'],
    },
  },
  {
    name: 'spawn_reviewer',
    description: 'Spawn a reviewer agent for a PR. Returns { approved, comments, prUrl }.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run ID from start_run' },
        prUrl: { type: 'string', description: 'GitHub PR URL to review' },
        criteria: { type: 'string', description: 'Optional review criteria' },
      },
      required: ['runId', 'prUrl'],
    },
  },
  {
    name: 'get_run_status',
    description: 'Get status of all tasks in a run.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run ID from start_run' },
      },
      required: ['runId'],
    },
  },
]
```

- [ ] **Step 4: Run unit tests**

```bash
npx vitest run tests/unit/chanakya-stdio-server.test.ts 2>&1 | tail -15
```

Expected: all 5 tests pass.

- [ ] **Step 5: Run full suite**

```bash
npm test 2>&1 | tail -8
```

Expected: 80 passed (new tests add to total).

- [ ] **Step 6: Commit**

```bash
git add src/runtime/chanakya-stdio-server.ts tests/unit/chanakya-stdio-server.test.ts
git commit -m "feat(runtime): ChanakayaStdioServer — stdio MCP server with 5 coordination tools"
```

---

## Task 3: chanakya serve --stdio CLI command

**Files:**
- Create: `src/cli/commands/serve.ts`
- Modify: `src/cli/index.ts`

- [ ] **Step 1: Create src/cli/commands/serve.ts**

```typescript
import { ChanakayaStdioServer } from '../../runtime/chanakya-stdio-server'

export async function serveCommand(opts: { stdio?: boolean }): Promise<void> {
  if (!opts.stdio) {
    console.error('Only --stdio mode is supported. Use: chanakya serve --stdio')
    process.exit(1)
  }

  const server = new ChanakayaStdioServer()
  await server.serve()
}
```

- [ ] **Step 2: Register in src/cli/index.ts**

Add after the existing `run` command block:

```typescript
import { serveCommand } from './commands/serve'

// ... (after the replay command)

program
  .command('serve')
  .description('Start chanakya as an MCP server')
  .option('--stdio', 'Use stdio transport (for MCP clients like Claude Code)')
  .action(async (opts: { stdio?: boolean }) => {
    await serveCommand(opts)
  })
```

- [ ] **Step 3: Build and smoke test**

```bash
npm run build 2>&1 | tail -5
node dist/cli/index.js serve --help
```

Expected: build succeeds, help shows `--stdio` option.

- [ ] **Step 4: Run full suite**

```bash
npm test 2>&1 | tail -8
```

Expected: 80 passed.

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/serve.ts src/cli/index.ts
git commit -m "feat(cli): add 'chanakya serve --stdio' command"
```

---

## Task 4: Integration test (skipped if gh not authenticated)

**Files:**
- Create: `tests/integration/spawn-via-stdio.test.ts`

- [ ] **Step 1: Create the integration test**

```typescript
import { describe, it, expect } from 'vitest'
import { execSync } from 'child_process'
import { ChanakayaStdioServer } from '../../src/runtime/chanakya-stdio-server'
import { GeminiAgent } from '../../src/agents/gemini-agent'

function ghAvailable(): boolean {
  try {
    execSync('gh auth status', { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

function geminiAvailable(): Promise<boolean> {
  return new GeminiAgent().available()
}

describe('spawn_agent via ChanakayaStdioServer', () => {
  it('spawns Gemini, writes file, returns prUrl', async () => {
    if (!(await geminiAvailable())) {
      console.log('SKIP: gemini not installed')
      return
    }
    if (!ghAvailable()) {
      console.log('SKIP: gh not authenticated')
      return
    }

    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(
      await server.handleTool('start_run', { intent: 'create a test file' })
    )

    const result = JSON.parse(
      await server.handleTool('spawn_agent', {
        runId,
        name: 'create-test-file',
        intent: "write the text 'hello from chanakya phase6' to stdio-test.txt",
        agent: 'gemini',
      })
    )

    expect(result.status).toBe('success')
    expect(result.taskId).toBeTruthy()
    expect(result.diff).toContain('stdio-test.txt')
    expect(result.prUrl).toMatch(/github\.com.*pull\/\d+/)
    expect(result.summary).toBeTruthy()
    expect(Array.isArray(result.artifacts)).toBe(true)
  }, 120_000)
})
```

- [ ] **Step 2: Add to vitest exclude list (skipped by default like spawn-claude)**

In `vitest.config.ts`, add to exclude:

```typescript
'**/spawn-via-stdio.test.ts',
```

- [ ] **Step 3: Run full suite**

```bash
npm test 2>&1 | tail -8
```

Expected: still 80 passed (new test excluded from default run).

- [ ] **Step 4: Commit**

```bash
git add tests/integration/spawn-via-stdio.test.ts vitest.config.ts
git commit -m "test(integration): spawn-via-stdio test (excluded from default suite)"
```

---

## Task 5: Document Claude Code MCP config in README

**Files:**
- Modify: `README.md` (create if not exists)

- [ ] **Step 1: Add MCP config section**

Check if `README.md` exists. If not, create it. Add or append:

```markdown
## Using Chanakya as an MCP Server

Add to your Claude Code `--mcp-config` or `~/.claude/mcp_servers.json`:

```json
{
  "mcpServers": {
    "chanakya": {
      "command": "node",
      "args": ["/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
    }
  }
}
```

### Available tools

| Tool | Description |
|------|-------------|
| `start_run` | Create a coordination context → `{ runId }` |
| `spawn_agent` | Spawn one sub-agent, returns when done → `{ taskId, status, prUrl?, diff, summary, artifacts, error? }` |
| `spawn_agents_parallel` | Spawn N agents concurrently → `[result, ...]` |
| `spawn_reviewer` | Review a PR with a fresh agent → `{ approved, comments, prUrl }` |
| `get_run_status` | List all tasks in a run → `{ tasks: [...] }` |

### Example (Claude Code session)

```
// Start a run
start_run({ intent: "add auth to the API" })
→ { runId: "abc-123" }

// Spawn agents in parallel
spawn_agents_parallel({ runId: "abc-123", tasks: [
  { name: "write-auth", intent: "implement JWT auth middleware" },
  { name: "write-tests", intent: "write tests for auth middleware" },
]})
→ [{ prUrl: "https://github.com/.../pull/10", ... }, { prUrl: "https://github.com/.../pull/11", ... }]

// Review a PR
spawn_reviewer({ runId: "abc-123", prUrl: "https://github.com/.../pull/10", criteria: "check token expiry handling" })
→ { approved: true, comments: ["token expiry handled correctly"] }
```
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: add MCP server usage guide to README"
```

---

## Final verification

- [ ] **Run full test suite one last time**

```bash
npm test 2>&1 | tail -8
```

Expected: all tests pass.

- [ ] **Build**

```bash
npm run build 2>&1 | tail -5
```

Expected: no errors.

- [ ] **Smoke test serve command**

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node dist/cli/index.js serve --stdio 2>/dev/null | head -5
```

Expected: JSON response listing the 5 chanakya tools.
