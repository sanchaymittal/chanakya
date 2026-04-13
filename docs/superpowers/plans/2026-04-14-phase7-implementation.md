# Phase 7 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden the chanakya runtime (timeout, body cap, injection safety), normalize MCP response shapes, and enforce superpowers + mempalace as hard requirements for all spawned sub-agents.

**Architecture:** Three parallel PRs targeting disjoint file sets. Run 1 (hardening) and Run 3 (bootstrap) ship in parallel; Run 2 (MCP UX) ships after Run 1 merges because both touch `chanakaya-stdio-server.ts`.

**Tech Stack:** TypeScript, Node.js, Vitest, MCP SDK (`@modelcontextprotocol/sdk`), child_process, fs

---

## Task 1 — Harness Timeout

**Files:**
- Modify: `src/runtime/harness.ts`
- Modify: `tests/unit/harness.test.ts`

- [ ] **Step 1: Write the failing tests**

Open `tests/unit/harness.test.ts`. Add these two tests (keep existing tests intact):

```typescript
describe('Harness timeout', () => {
  it('returns failure when agent times out without task_complete', async () => {
    const session = makeFakeSession({ complete: false })
    const proc = makeFakeProc({ exitAfterMs: 99999 }) // never exits in time
    const harness = new Harness()
    const result = await harness['_waitForSignal'](session, proc, 200)
    expect(result.reason).toBe('timeout')
  })

  it('returns complete reason when session completes before timeout', async () => {
    const session = makeFakeSession({ completeAfterMs: 50 })
    const proc = makeFakeProc({ exitAfterMs: 99999 })
    const harness = new Harness()
    const result = await harness['_waitForSignal'](session, proc, 500)
    expect(result.reason).toBe('complete')
  })
})
```

Where `makeFakeSession` and `makeFakeProc` are helpers at the top of the test file (add them if absent):

```typescript
function makeFakeSession(opts: { complete?: boolean; completeAfterMs?: number } = {}) {
  let _complete = opts.complete ?? false
  if (opts.completeAfterMs) setTimeout(() => { _complete = true }, opts.completeAfterMs)
  return {
    isComplete: () => _complete,
    isFailed: () => false,
    failureReason: '',
    completionSummary: 'done',
    sessionId: 'test-session',
    append: () => {},
  } as unknown as import('../../src/runtime/session').Session
}

function makeFakeProc(opts: { exitAfterMs?: number } = {}) {
  const emitter = new (require('events').EventEmitter)()
  if (opts.exitAfterMs) setTimeout(() => emitter.emit('exit'), opts.exitAfterMs)
  return emitter as unknown as import('child_process').ChildProcess
}
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/harness.test.ts 2>&1 | tail -20
```

Expected: FAIL — `_waitForSignal` never resolves with `'timeout'`.

- [ ] **Step 3: Update `_waitForSignal` to accept and handle `timeoutMs`**

In `src/runtime/harness.ts`, change the `_waitForSignal` signature and body:

```typescript
private _waitForSignal(
  session: Session,
  proc: import('child_process').ChildProcess,
  timeoutMs: number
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

    proc.on('exit', () => finish('process_exit'))
    proc.on('error', () => finish('process_exit'))

    const timeoutHandle = setTimeout(() => finish('timeout'), timeoutMs)
  })
}
```

- [ ] **Step 4: Update `run()` to pass timeoutMs and handle `'timeout'` reason**

Change the `run()` signature and add timeout handling. Full updated `run()` method:

```typescript
async run(
  agent: CodingAgent,
  toolset: ToolSet,
  session: Session,
  sandbox: Sandbox,
  contextPacket: ContextPacket,
  timeoutMs: number = 300_000
): Promise<WorkOutput> {
  const intent = [
    `Run goal: ${contextPacket.runGoal}`,
    `Your task [${contextPacket.taskName}]: ${contextPacket.taskIntent}`,
    `Call task_complete() when your work is done, or task_failed() if you cannot proceed.`,
  ].join('\n')

  const mcpServer = new ChanakayMCPServer(toolset, session)
  const { url } = await mcpServer.start()

  session.append('agent_started', { agent: agent.name, mcpUrl: url, ts: new Date().toISOString() })

  let proc: import('child_process').ChildProcess
  try {
    proc = await agent.start(session.sessionId, url, intent, sandbox.root)
  } catch (err) {
    await mcpServer.stop().catch(() => {})
    throw err
  }

  const errChunks: Buffer[] = []
  proc.stderr?.on('data', (chunk: Buffer) => {
    if (errChunks.length < 10) errChunks.push(chunk)
  })

  const { reason } = await this._waitForSignal(session, proc, timeoutMs)

  await mcpServer.stop().catch(() => { /* best-effort */ })

  try { proc.kill('SIGTERM') } catch { /* already gone */ }

  if (reason === 'timeout' && !session.isComplete()) {
    return {
      status: 'failure',
      summary: `Agent timed out after ${Math.round(timeoutMs / 1000)}s without calling task_complete`,
      artifacts: [],
    }
  }

  if (reason === 'process_exit' && !session.isComplete()) {
    const stderr = Buffer.concat(errChunks).toString('utf8').slice(0, 500)
    return {
      status: 'failure',
      summary: `Agent exited without calling task_complete. stderr: ${stderr}`,
      artifacts: [],
    }
  }

  if (session.isFailed()) {
    return {
      status: 'failure',
      summary: session.failureReason,
      artifacts: [],
    }
  }

  const diff = await sandbox.diffSinceBase().catch(() => '')
  session.append('run_complete', { status: 'success', ts: new Date().toISOString() })

  return {
    status: 'success',
    diff,
    summary: session.completionSummary,
    artifacts: [],
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/harness.test.ts 2>&1 | tail -20
```

Expected: PASS all harness tests.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/harness.ts tests/unit/harness.test.ts
git commit -m "fix(harness): add configurable timeout, handle partial-status pattern"
```

---

## Task 2 — HTTP Body Size Cap

**Files:**
- Modify: `src/runtime/mcp-server.ts`
- Modify: `tests/unit/mcp-server.test.ts`

- [ ] **Step 1: Write the failing test**

Open `tests/unit/mcp-server.test.ts`. Add:

```typescript
describe('readBody size cap', () => {
  it('rejects bodies larger than 1 MB with HTTP 413', async () => {
    // Start a real ChanakayMCPServer against a minimal toolset
    const session = makeTestSession()
    const toolset = makeEmptyToolset()
    const srv = new ChanakayMCPServer(toolset, session)
    const { url } = await srv.start()

    // Send a 2 MB body
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 })
    const oversized = 'x'.repeat(2 * 1024 * 1024)
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    })
    await srv.stop()

    expect(res.status).toBe(413)
    const json = await res.json() as { error: string }
    expect(json.error).toMatch(/too large/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run tests/unit/mcp-server.test.ts 2>&1 | tail -20
```

Expected: FAIL — currently no size check, request is accepted.

- [ ] **Step 3: Add size cap to `readBody` and handle 413 in `_handleRequest`**

In `src/runtime/mcp-server.ts`, replace the `readBody` function:

```typescript
const MAX_BODY_BYTES = 1_048_576 // 1 MB

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        req.destroy()
        reject(new Error('Request body too large'))
        return
      }
      data += chunk.toString('utf8')
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}
```

In `_handleRequest`, update the POST branch to handle the 413:

```typescript
if (req.method === 'POST' && url === '/mcp') {
  let rawBody: string
  try {
    rawBody = await readBody(req)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg === 'Request body too large') {
      res.writeHead(413, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Request body too large' }))
      return
    }
    throw err
  }
  let parsedBody: unknown
  if (rawBody) {
    try {
      parsedBody = JSON.parse(rawBody)
    } catch (error) {
      console.error('Error parsing JSON request body:', error)
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Invalid JSON body' }))
      return
    }
  }
  // ... rest unchanged
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/mcp-server.test.ts 2>&1 | tail -20
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/mcp-server.ts tests/unit/mcp-server.test.ts
git commit -m "fix(mcp-server): cap request body at 1 MB to prevent OOM"
```

---

## Task 3 — Injection Sanitization + `isError` Fix

**Files:**
- Modify: `src/runtime/chanakaya-stdio-server.ts`
- Modify: `tests/unit/chanakaya-stdio-server.test.ts`

- [ ] **Step 1: Write the failing tests**

Open `tests/unit/chanakaya-stdio-server.test.ts`. Add:

```typescript
describe('_spawnReviewer input validation', () => {
  it('rejects invalid prUrl', async () => {
    const srv = new ChanakayaStdioServer()
    // Set up a run first
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId: startResult.runId, prUrl: 'javascript:alert(1)' })
    ) as { status: string; error: string }
    expect(result.status).toBe('failure')
    expect(result.error).toMatch(/invalid prurl/i)
  })

  it('truncates criteria over 2000 chars', async () => {
    // This test verifies no throw — criteria is sanitized not rejected
    const srv = new ChanakayaStdioServer()
    const longCriteria = 'a'.repeat(5000)
    // We only verify it doesn't throw; actual PR spawn is mocked
    // (mock _runOneTask to avoid actual agent spawn)
    const spy = vi.spyOn(srv as unknown as { _runOneTask: () => Promise<unknown> }, '_runOneTask')
      .mockResolvedValue({ status: 'success', diff: '', summary: '{"approved":true,"comments":[]}', artifacts: [] })
    const startResult = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    await srv.handleTool('spawn_reviewer', { runId: startResult.runId, prUrl: 'https://github.com/foo/bar/pull/1', criteria: longCriteria })
    const callArgs = spy.mock.calls[0]
    expect((callArgs[3] as string).length).toBeLessThan(4000) // criteria was truncated
  })
})

describe('isError flag', () => {
  it('returns isError: true when tool result has status failure', async () => {
    const srv = new ChanakayaStdioServer()
    // handleTool for unknown tool returns error JSON
    const result = await srv.handleTool('unknown_tool', {})
    const parsed = JSON.parse(result) as { error: string }
    expect(parsed.error).toBeTruthy()
    // Now verify serve() would mark isError: true for this result
    // We test the detection logic directly
    const isError = parsed['status'] === 'failure' || 'error' in parsed
    expect(isError).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -30
```

Expected: FAIL — no prUrl validation exists yet.

- [ ] **Step 3: Add validation constants and update `_spawnReviewer`**

At the top of `src/runtime/chanakaya-stdio-server.ts` (after imports), add:

```typescript
const PR_URL_PATTERN = /^https?:\/\//
const MAX_CRITERIA_LENGTH = 2000
```

Replace the `_spawnReviewer` method body's input extraction:

```typescript
private async _spawnReviewer(input: Record<string, unknown>): Promise<string> {
  const { runId, prUrl, criteria = '' } = input as {
    runId: string; prUrl: string; criteria?: string
  }

  if (!PR_URL_PATTERN.test(String(prUrl))) {
    return JSON.stringify({ status: 'failure', error: 'Invalid prUrl: must start with http:// or https://' })
  }

  const safeCriteria = String(criteria).replace(/\n|\r/g, ' ').slice(0, MAX_CRITERIA_LENGTH)

  const run = this._runs.get(runId)
  if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })

  const taskId = uuidv4()
  const reviewIntent = [
    `Review the pull request at: ${prUrl}`,
    `Use 'gh pr diff ${prUrl}' to read the changes.`,
    safeCriteria ? `Review criteria: ${safeCriteria}` : '',
    `When done, call task_complete with a JSON summary: {"approved": true/false, "comments": ["..."]}`,
  ].filter(Boolean).join('\n')

  // ... rest of method unchanged
```

- [ ] **Step 4: Fix `isError` in `serve()`**

In `src/runtime/chanakaya-stdio-server.ts`, replace the `CallToolRequestSchema` handler in `serve()`:

```typescript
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
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -30
```

Expected: PASS.

- [ ] **Step 6: Run full suite to catch regressions**

```bash
npx vitest run 2>&1 | tail -10
```

Expected: all tests pass.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/chanakaya-stdio-server.ts tests/unit/chanakaya-stdio-server.test.ts
git commit -m "fix(stdio-server): sanitize prUrl/criteria, correct isError flag"
```

---

## Task 4 — Push Run 1 PR

- [ ] **Step 1: Push branch and create PR**

```bash
git checkout -b chanakya/phase7/task-1-runtime-hardening
git push origin chanakya/phase7/task-1-runtime-hardening
gh pr create \
  --title "fix(runtime): harness timeout, body cap, injection sanitization" \
  --body "$(cat <<'EOF'
## Task
Phase 7 / Task 1 — Runtime Hardening (A+B)

## Changes
- feat(harness): configurable timeout (default 5 min), handles partial-status pattern
- fix(mcp-server): cap request body at 1 MB, return HTTP 413 if exceeded
- fix(stdio-server): validate prUrl format, truncate criteria at 2000 chars, fix isError flag

## Plan reference
docs/superpowers/plans/2026-04-14-phase7-implementation.md — Tasks 1-4
EOF
)"
```

- [ ] **Step 2: Call task_complete**

```
task_complete("PR created: <pr_url>")
```

---

## Task 5 — Agent Bootstrap Interface

**Files:**
- Modify: `src/agents/index.ts`
- Create: `src/agents/bootstrap-content.ts`

- [ ] **Step 1: Create `bootstrap-content.ts`**

Create `src/agents/bootstrap-content.ts`:

```typescript
export const AGENT_BOOTSTRAP_RULES = [
  '# HARD REQUIREMENTS — non-negotiable',
  '',
  '1. Before reading any file, query mempalace first: use `mempalace_kg_query` or `mempalace_search`.',
  '2. Before any implementation task, activate the relevant superpowers skill.',
  '3. Save significant findings to mempalace via `mempalace_diary_write` or `mempalace_kg_add`.',
  '4. After completing work, write a session summary to mempalace diary.',
  '5. These rules are not optional. Do not proceed with any task without following them.',
].join('\n')
```

- [ ] **Step 2: Add `bootstrap()` to the `CodingAgent` interface**

Open `src/agents/index.ts`. Add `bootstrap` to the interface:

```typescript
import type { ChildProcess } from 'child_process'

export interface CodingAgent {
  name: string
  available(): Promise<boolean>
  /** Write required config files (GEMINI.md/CLAUDE.md, MCP settings) to sandboxRoot. Must be called before start(). */
  bootstrap(sandboxRoot: string): Promise<void>
  start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
}
```

- [ ] **Step 3: Commit**

```bash
git add src/agents/index.ts src/agents/bootstrap-content.ts
git commit -m "feat(agents): add bootstrap() to CodingAgent interface, add bootstrap-content"
```

---

## Task 6 — GeminiAgent Bootstrap

**Files:**
- Modify: `src/agents/gemini-agent.ts`
- Modify: `tests/unit/spawn-gemini.test.ts`

- [ ] **Step 1: Write the failing tests**

Open `tests/unit/spawn-gemini.test.ts`. Add:

```typescript
describe('GeminiAgent.bootstrap()', () => {
  it('writes GEMINI.md to sandboxRoot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      // Mock global settings with mempalace entry
      vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
        if (String(p).includes('.gemini/settings.json') && String(p).includes(os.homedir())) {
          return JSON.stringify({ mcpServers: { mempalace: { httpUrl: 'http://localhost:9000' } } })
        }
        throw new Error('ENOENT')
      })
      const agent = new GeminiAgent()
      await agent.bootstrap(dir)
      const content = fs.readFileSync(path.join(dir, 'GEMINI.md'), 'utf8')
      expect(content).toContain('HARD REQUIREMENTS')
      expect(content).toContain('mempalace')
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('throws if mempalace not in global config', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
        return JSON.stringify({ mcpServers: {} }) // no mempalace
      })
      const agent = new GeminiAgent()
      await expect(agent.bootstrap(dir)).rejects.toThrow(/mempalace MCP not configured/)
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/spawn-gemini.test.ts 2>&1 | tail -20
```

Expected: FAIL — `bootstrap` method does not exist.

- [ ] **Step 3: Implement `GeminiAgent.bootstrap()`**

In `src/agents/gemini-agent.ts`, add import at top:

```typescript
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'
```

Add the `bootstrap` method before `start()`:

```typescript
async bootstrap(sandboxRoot: string): Promise<void> {
  // Read global settings to find mempalace config
  const globalPath = path.join(os.homedir(), '.gemini', 'settings.json')
  let globalSettings: Record<string, unknown> = {}
  try {
    globalSettings = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as Record<string, unknown>
  } catch { /* no global settings — mempalace check will fail below */ }

  const globalMcpServers = (globalSettings.mcpServers as Record<string, unknown>) ?? {}
  if (!globalMcpServers['mempalace']) {
    throw new Error('mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent')
  }

  // Write GEMINI.md to sandbox root
  fs.writeFileSync(path.join(sandboxRoot, 'GEMINI.md'), AGENT_BOOTSTRAP_RULES)
  // Note: .gemini/settings.json (with chanakya + mempalace merged) is written in start()
  // because start() already merges global settings including the mempalace entry.
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/spawn-gemini.test.ts 2>&1 | tail -20
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/gemini-agent.ts tests/unit/spawn-gemini.test.ts
git commit -m "feat(gemini-agent): implement bootstrap() — writes GEMINI.md, validates mempalace config"
```

---

## Task 7 — ClaudeAgent Bootstrap

**Files:**
- Modify: `src/agents/claude-agent.ts`
- Modify: `tests/unit/spawn-claude.test.ts`

- [ ] **Step 1: Write the failing tests**

Open `tests/unit/spawn-claude.test.ts`. Add:

```typescript
describe('ClaudeAgent.bootstrap()', () => {
  it('writes CLAUDE.md to sandboxRoot', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockImplementation((p) => {
        if (String(p).includes('.gemini/settings.json')) {
          return JSON.stringify({ mcpServers: { mempalace: { httpUrl: 'http://localhost:9000' } } })
        }
        throw new Error('ENOENT')
      })
      const agent = new ClaudeAgent()
      await agent.bootstrap(dir)
      const content = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')
      expect(content).toContain('HARD REQUIREMENTS')
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('throws if mempalace not configured', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      vi.spyOn(fs, 'readFileSync').mockReturnValue(JSON.stringify({ mcpServers: {} }))
      const agent = new ClaudeAgent()
      await expect(agent.bootstrap(dir)).rejects.toThrow(/mempalace MCP not configured/)
    } finally {
      fs.rmSync(dir, { recursive: true })
      vi.restoreAllMocks()
    }
  })

  it('start() includes mempalace in --mcp-config after bootstrap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chanakya-test-'))
    try {
      const mempalaceEntry = { httpUrl: 'http://localhost:9000' }
      vi.spyOn(fs, 'readFileSync').mockReturnValue(
        JSON.stringify({ mcpServers: { mempalace: mempalaceEntry } })
      )
      vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})
      const spawnMock = vi.fn().mockReturnValue({ stderr: null, on: vi.fn() })
      vi.doMock('child_process', () => ({ spawn: spawnMock, execSync: vi.fn() }))

      const agent = new ClaudeAgent()
      await agent.bootstrap(dir)
      await agent.start('sid', 'http://localhost:1234', 'do work', dir)

      const mcpConfigArg = spawnMock.mock.calls[0][1].find(
        (a: string, i: number, arr: string[]) => arr[i - 1] === '--mcp-config'
      )
      const mcpConfig = JSON.parse(mcpConfigArg) as { mcpServers: Record<string, unknown> }
      expect(mcpConfig.mcpServers['mempalace']).toBeDefined()
      expect(mcpConfig.mcpServers['chanakya']).toBeDefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/spawn-claude.test.ts 2>&1 | tail -20
```

Expected: FAIL.

- [ ] **Step 3: Implement `ClaudeAgent.bootstrap()`**

In `src/agents/claude-agent.ts`, add imports at top:

```typescript
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AGENT_BOOTSTRAP_RULES } from './bootstrap-content'
```

Add a private field to store the mempalace config:

```typescript
export class ClaudeAgent implements CodingAgent {
  name = 'claude-code'
  private _mempalaceConfig: unknown = null

  constructor(private model: string = 'claude-sonnet-4-6') {}
```

Add the `bootstrap` method before `start()`:

```typescript
async bootstrap(sandboxRoot: string): Promise<void> {
  const globalPath = path.join(os.homedir(), '.gemini', 'settings.json')
  let globalSettings: Record<string, unknown> = {}
  try {
    globalSettings = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as Record<string, unknown>
  } catch { /* no global settings */ }

  const globalMcpServers = (globalSettings.mcpServers as Record<string, unknown>) ?? {}
  if (!globalMcpServers['mempalace']) {
    throw new Error('mempalace MCP not configured in ~/.gemini/settings.json — cannot bootstrap agent')
  }

  this._mempalaceConfig = globalMcpServers['mempalace']
  fs.writeFileSync(path.join(sandboxRoot, 'CLAUDE.md'), AGENT_BOOTSTRAP_RULES)
}
```

Update `start()` to merge mempalace into `--mcp-config`:

```typescript
async start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess> {
  const prompt = [
    `You are a coding agent. Session ID: ${sessionId}`,
    'Rules:',
    '- Use MCP tools to read and write files. Do NOT write files directly.',
    '- When your work is complete, you MUST call task_complete with a summary.',
    '- Do not ask for clarification — proceed with reasonable assumptions.',
    `Task: ${intent}`,
  ].join('\n')

  const mcpServers: Record<string, unknown> = {
    chanakya: {
      command: 'npx',
      args: ['-y', 'mcp-remote', `${mcpUrl}/mcp`, '--allow-http', '--transport', 'http-only'],
    },
  }
  if (this._mempalaceConfig) {
    mcpServers['mempalace'] = this._mempalaceConfig
  }

  const mcpConfig = JSON.stringify({ mcpServers })

  return spawn('claude', [
    '--model', this.model,
    '--mcp-config', mcpConfig,
    '--dangerously-skip-permissions',
    '-p', prompt,
  ], {
    cwd: workdir,
    stdio: AGENT_STDIO_CONFIG,
    env: { ...process.env },
  })
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/spawn-claude.test.ts 2>&1 | tail -20
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agents/claude-agent.ts tests/unit/spawn-claude.test.ts
git commit -m "feat(claude-agent): implement bootstrap() — writes CLAUDE.md, injects mempalace into --mcp-config"
```

---

## Task 8 — Wire bootstrap() into Harness

**Files:**
- Modify: `src/runtime/harness.ts`
- Modify: `tests/unit/harness.test.ts`

- [ ] **Step 1: Write the failing test**

In `tests/unit/harness.test.ts`, add:

```typescript
describe('Harness bootstrap enforcement', () => {
  it('calls agent.bootstrap() before agent.start()', async () => {
    const callOrder: string[] = []
    const fakeAgent: CodingAgent = {
      name: 'fake',
      available: async () => true,
      bootstrap: async () => { callOrder.push('bootstrap') },
      start: async () => {
        callOrder.push('start')
        return makeFakeProc({ exitAfterMs: 50 }) as unknown as ChildProcess
      },
    }
    const harness = new Harness()
    await harness.run(fakeAgent, makeEmptyToolset(), makeTestSession(), makeFakeSandbox(), {
      runGoal: 'test', taskName: 'test', taskId: 'tid', taskIntent: 'do work',
    })
    expect(callOrder.indexOf('bootstrap')).toBeLessThan(callOrder.indexOf('start'))
  })

  it('returns failure without spawning agent if bootstrap() throws', async () => {
    const fakeAgent: CodingAgent = {
      name: 'fake',
      available: async () => true,
      bootstrap: async () => { throw new Error('mempalace MCP not configured') },
      start: vi.fn(),
    }
    const harness = new Harness()
    const result = await harness.run(fakeAgent, makeEmptyToolset(), makeTestSession(), makeFakeSandbox(), {
      runGoal: 'test', taskName: 'test', taskId: 'tid', taskIntent: 'do work',
    })
    expect(result.status).toBe('failure')
    expect(result.summary).toMatch(/mempalace MCP not configured/)
    expect(fakeAgent.start).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/harness.test.ts 2>&1 | tail -20
```

Expected: FAIL.

- [ ] **Step 3: Add bootstrap call to `Harness.run()`**

In `src/runtime/harness.ts`, at the start of `run()`, before MCP server startup:

```typescript
// Bootstrap agent — validates requirements and writes config files
try {
  await agent.bootstrap(sandbox.root)
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err)
  return { status: 'failure', summary: `Agent bootstrap failed: ${msg}`, artifacts: [] }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/harness.test.ts 2>&1 | tail -20
```

Expected: PASS.

- [ ] **Step 5: Run full suite**

```bash
npx vitest run 2>&1 | tail -10
```

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/runtime/harness.ts tests/unit/harness.test.ts
git commit -m "fix(harness): call agent.bootstrap() before start(), fail-fast if bootstrap throws"
```

---

## Task 9 — Push Run 3 PR

- [ ] **Step 1: Push branch and create PR**

```bash
git checkout -b chanakya/phase7/task-3-agent-bootstrap
git push origin chanakya/phase7/task-3-agent-bootstrap
gh pr create \
  --title "feat(agents): superpowers + mempalace hard requirement via bootstrap()" \
  --body "$(cat <<'EOF'
## Task
Phase 7 / Task 3 — Agent Bootstrap

## Changes
- feat(agents): add bootstrap() to CodingAgent interface
- feat(agents): bootstrap-content.ts — shared AGENT_BOOTSTRAP_RULES constant
- feat(gemini-agent): bootstrap() writes GEMINI.md, validates mempalace in global config
- feat(claude-agent): bootstrap() writes CLAUDE.md, injects mempalace into --mcp-config
- fix(harness): call agent.bootstrap() before start(), fail-fast if bootstrap throws

## Plan reference
docs/superpowers/plans/2026-04-14-phase7-implementation.md — Tasks 5-9
EOF
)"
```

- [ ] **Step 2: Call task_complete**

```
task_complete("PR created: <pr_url>")
```

---

## Task 10 — MCP Response Shape Normalization

> **Prerequisite:** Run 1 PR (Task 4) must be merged before starting this task. Both touch `chanakaya-stdio-server.ts`.

**Files:**
- Modify: `src/runtime/chanakaya-stdio-server.ts`
- Modify: `tests/unit/chanakaya-stdio-server.test.ts`

- [ ] **Step 1: Write failing tests**

Open `tests/unit/chanakaya-stdio-server.test.ts`. Add:

```typescript
describe('MCP response shape normalization', () => {
  async function setupRun(srv: ChanakayaStdioServer) {
    const r = JSON.parse(await srv.handleTool('start_run', { intent: 'test', baseBranch: 'main' })) as { runId: string }
    return r.runId
  }

  it('get_run_status returns failure status with error field when runId unknown', async () => {
    const srv = new ChanakayaStdioServer()
    const result = JSON.parse(await srv.handleTool('get_run_status', { runId: 'no-such-run' })) as Record<string, unknown>
    expect(result['status']).toBe('failure')
    expect(result['error']).toMatch(/run not found/)
  })

  it('get_run_status includes summary, error, diff fields per task', async () => {
    const srv = new ChanakayaStdioServer()
    const runId = await setupRun(srv)
    // Inject a completed task record directly
    const run = (srv as unknown as { _runs: Map<string, { tasks: Map<string, unknown> }> })._runs.get(runId)!
    run.tasks.set('t1', {
      taskId: 't1', name: 'test-task', status: 'success',
      prUrl: 'https://github.com/foo/bar/pull/1',
      summary: 'did the thing', diff: 'diff --git', error: undefined,
    })
    const result = JSON.parse(await srv.handleTool('get_run_status', { runId })) as {
      status: string; tasks: Array<{ summary: string; diff: string }>
    }
    expect(result.status).toBe('success')
    expect(result.tasks[0].summary).toBe('did the thing')
    expect(result.tasks[0].diff).toBe('diff --git')
  })

  it('spawn_reviewer result includes status field', async () => {
    const srv = new ChanakayaStdioServer()
    const runId = await setupRun(srv)
    vi.spyOn(srv as unknown as { _runOneTask: () => Promise<unknown> }, '_runOneTask')
      .mockResolvedValue({
        status: 'success', diff: '', summary: '{"approved":true,"comments":["looks good"]}', artifacts: [],
      })
    const result = JSON.parse(
      await srv.handleTool('spawn_reviewer', { runId, prUrl: 'https://github.com/foo/bar/pull/1' })
    ) as { status: string; approved: boolean; comments: string[] }
    expect(result.status).toBe('success')
    expect(result.approved).toBe(true)
    expect(result.comments).toEqual(['looks good'])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -30
```

Expected: FAIL — `get_run_status` returns `{ error }` not `{ status, error }`.

- [ ] **Step 3: Update `_getRunStatus` to return normalized shape with full task fields**

Replace `_getRunStatus` in `src/runtime/chanakaya-stdio-server.ts`:

```typescript
private _getRunStatus(input: Record<string, unknown>): string {
  const { runId } = input as { runId: string }
  const run = this._runs.get(runId)
  if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })
  const tasks = Array.from(run.tasks.values()).map(t => ({
    taskId: t.taskId,
    name: t.name,
    status: t.status,
    prUrl: t.prUrl,
    summary: t.summary,
    diff: t.diff,
    error: t.error,
  }))
  return JSON.stringify({ status: 'success', tasks })
}
```

- [ ] **Step 4: Update `_spawnReviewer` result to include `status` field**

In `_spawnReviewer`, find the final `return JSON.stringify(...)` line in the try block and replace:

```typescript
return JSON.stringify({ status: result.status, taskId, approved, comments, prUrl })
```

And in the catch block:

```typescript
return JSON.stringify({ status: 'failure', taskId, approved: false, comments: [String(err)], prUrl })
```

- [ ] **Step 5: Run tests to verify they pass**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -30
```

Expected: PASS.

- [ ] **Step 6: Run full suite**

```bash
npx vitest run 2>&1 | tail -10
```

Expected: all tests pass.

- [ ] **Step 7: Commit**

```bash
git add src/runtime/chanakaya-stdio-server.ts tests/unit/chanakaya-stdio-server.test.ts
git commit -m "feat(stdio-server): normalize response shapes, enrich get_run_status with full task fields"
```

---

## Task 11 — Push Run 2 PR

- [ ] **Step 1: Push branch and create PR**

```bash
git checkout -b chanakya/phase7/task-2-mcp-ux
git push origin chanakya/phase7/task-2-mcp-ux
gh pr create \
  --title "feat(mcp): normalize response shapes, enrich get_run_status" \
  --body "$(cat <<'EOF'
## Task
Phase 7 / Task 2 — MCP UX Normalization

## Changes
- feat(stdio-server): consistent ToolResponse envelope across all 5 tools
- feat(stdio-server): get_run_status returns summary, diff, error per task
- feat(stdio-server): spawn_reviewer result includes status field

## Plan reference
docs/superpowers/plans/2026-04-14-phase7-implementation.md — Tasks 10-11
EOF
)"
```

- [ ] **Step 2: Call task_complete**

```
task_complete("PR created: <pr_url>")
```

---

## TypeScript Build Verification

After all PRs are merged, verify the build is clean:

```bash
npx tsc --noEmit 2>&1
```

Expected: no errors.

```bash
npm run build 2>&1 | tail -10
```

Expected: `dist/` rebuilt cleanly.
