# Phase 10: Token Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Track input/output/cached tokens for all chanakya agent runs (Gemini + Claude subagents and harness orchestrator), stored in SQLite and surfaced via `chanakya status` and `chanakya tokens <runId>`.

**Architecture:** New `token_usage` SQLite table stores per-task/per-source token rows. A `token-parser.ts` utility extracts token counts from Gemini stderr and Claude stream-json stdout. `Harness.run()` calls parsers post-signal and INSERTs results. A new `report_tokens` MCP tool lets the Claude Code orchestrator self-report. Two CLI surfaces: summary inline in `chanakya status`, detail in new `chanakya tokens` command.

**Tech Stack:** TypeScript, better-sqlite3, Node.js child_process (existing), vitest, chalk (existing)

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `src/memory/sqlite.ts` | Modify | Add `token_usage` table + `insertTokenUsage`, `getRunTokenSummary`, `getRunTokenDetail` |
| `src/runtime/token-parser.ts` | Create | `parseGeminiTokens(stderr)` + `parseClaudeTokens(stdout)` — pure functions, no I/O |
| `src/runtime/harness.ts` | Modify | Remove 10-chunk stderr cap, add stdout buffering, call parsers + `insertTokenUsage` |
| `src/agents/claude-agent.ts` | Modify | Add `--output-format stream-json` to spawn args |
| `src/tools/report-tokens.ts` | Create | `makeReportTokens(runId)` factory returning a `ToolFn` |
| `src/runtime/tool-registry.ts` | Modify | Register `report_tokens` in `assembleWithCoordination` |
| `src/cli/commands/tokens.ts` | Create | `tokensCommand(runId)` — per-task/per-source breakdown display |
| `src/cli/index.ts` | Modify | Register `chanakya tokens <run-id>` command |
| `src/cli/commands/status.ts` | Modify | Add token summary line to `showRunDetail` |
| `tests/unit/token-usage-sqlite.test.ts` | Create | Unit tests for `insertTokenUsage`, `getRunTokenSummary`, `getRunTokenDetail` |
| `tests/unit/token-parser.test.ts` | Create | Unit tests for `parseGeminiTokens` + `parseClaudeTokens` |
| `tests/unit/tools/report-tokens.test.ts` | Create | Unit tests for `makeReportTokens` tool |

---

## Task 1: `token_usage` SQLite table + functions

**Files:**
- Modify: `src/memory/sqlite.ts`
- Create: `tests/unit/token-usage-sqlite.test.ts`

- [ ] **Step 1: Write failing tests**

Create `tests/unit/token-usage-sqlite.test.ts`:

```typescript
import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import {
  createRun,
  insertTokenUsage,
  getRunTokenSummary,
  getRunTokenDetail,
  closeDb,
} from '../../src/memory/sqlite'

describe('token_usage SQLite', () => {
  const runId = uuidv4()
  const taskId = uuidv4()

  afterAll(() => {
    closeDb()
  })

  it('insertTokenUsage stores a row', () => {
    createRun(runId, 'test intent')
    insertTokenUsage(runId, taskId, 'subagent:gemini', {
      input_tokens: 1000,
      output_tokens: 500,
      cached_tokens: 100,
    })
    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(1)
    expect(rows[0].run_id).toBe(runId)
    expect(rows[0].task_id).toBe(taskId)
    expect(rows[0].source).toBe('subagent:gemini')
    expect(rows[0].input_tokens).toBe(1000)
    expect(rows[0].output_tokens).toBe(500)
    expect(rows[0].cached_tokens).toBe(100)
  })

  it('insertTokenUsage allows null task_id (harness row)', () => {
    const runId2 = uuidv4()
    createRun(runId2, 'harness test')
    insertTokenUsage(runId2, null, 'harness', {
      input_tokens: 2000,
      output_tokens: 800,
      cached_tokens: 0,
    })
    const rows = getRunTokenDetail(runId2)
    expect(rows).toHaveLength(1)
    expect(rows[0].task_id).toBeNull()
    expect(rows[0].source).toBe('harness')
  })

  it('getRunTokenSummary aggregates correctly across sources', () => {
    const runId3 = uuidv4()
    createRun(runId3, 'multi-source test')
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 1000, output_tokens: 400, cached_tokens: 50 })
    insertTokenUsage(runId3, uuidv4(), 'subagent:gemini', { input_tokens: 800, output_tokens: 300, cached_tokens: 30 })
    insertTokenUsage(runId3, null, 'harness', { input_tokens: 500, output_tokens: 200, cached_tokens: 0 })

    const summary = getRunTokenSummary(runId3)
    expect(summary).not.toBeNull()
    expect(summary!.input_tokens).toBe(2300)
    expect(summary!.output_tokens).toBe(900)
    expect(summary!.cached_tokens).toBe(80)
    expect(summary!.by_source).toHaveLength(2) // gemini + harness
    const geminiRow = summary!.by_source.find(r => r.source === 'subagent:gemini')
    expect(geminiRow!.count).toBe(2)
    expect(geminiRow!.input_tokens).toBe(1800)
  })

  it('getRunTokenSummary returns null for run with no token rows', () => {
    const emptyRun = uuidv4()
    createRun(emptyRun, 'no tokens')
    const summary = getRunTokenSummary(emptyRun)
    expect(summary).toBeNull()
  })

  it('getRunTokenDetail returns rows ordered by ts', () => {
    const runId4 = uuidv4()
    createRun(runId4, 'ordered test')
    insertTokenUsage(runId4, uuidv4(), 'subagent:gemini', { input_tokens: 100, output_tokens: 50, cached_tokens: 0 })
    insertTokenUsage(runId4, null, 'harness', { input_tokens: 200, output_tokens: 80, cached_tokens: 0 })
    const rows = getRunTokenDetail(runId4)
    expect(rows).toHaveLength(2)
    expect(rows[0].ts <= rows[1].ts).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
npx vitest run tests/unit/token-usage-sqlite.test.ts
```

Expected: FAIL with `insertTokenUsage is not a function` or similar.

- [ ] **Step 3: Add `token_usage` table to `initSchema` in `src/memory/sqlite.ts`**

In the `db.exec(...)` block inside `initSchema`, append after the `dag_tasks` CREATE:

```typescript
    CREATE TABLE IF NOT EXISTS token_usage (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id          TEXT    NOT NULL,
      task_id         TEXT,
      source          TEXT    NOT NULL,
      input_tokens    INTEGER NOT NULL DEFAULT 0,
      output_tokens   INTEGER NOT NULL DEFAULT 0,
      cached_tokens   INTEGER NOT NULL DEFAULT 0,
      ts              TEXT    NOT NULL,
      FOREIGN KEY (run_id) REFERENCES runs(id)
    );
    CREATE INDEX IF NOT EXISTS idx_token_usage_run_id ON token_usage(run_id);
```

- [ ] **Step 4: Add interfaces and functions to `src/memory/sqlite.ts`**

After the existing `export function closeDb()` block, append:

```typescript
export interface TokenUsageRow {
  id: number
  run_id: string
  task_id: string | null
  source: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  ts: string
}

export interface TokenSourceSummary {
  source: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  count: number
}

export interface TokenSummary {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  by_source: TokenSourceSummary[]
}

export function insertTokenUsage(
  runId: string,
  taskId: string | null,
  source: string,
  tokens: { input_tokens: number; output_tokens: number; cached_tokens: number }
): void {
  getDb()
    .prepare(
      'INSERT INTO token_usage (run_id, task_id, source, input_tokens, output_tokens, cached_tokens, ts) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(runId, taskId, source, tokens.input_tokens, tokens.output_tokens, tokens.cached_tokens, new Date().toISOString())
}

export function getRunTokenSummary(runId: string): TokenSummary | null {
  const rows = getDb()
    .prepare(
      `SELECT source,
              COUNT(*) as count,
              SUM(input_tokens)  as input_tokens,
              SUM(output_tokens) as output_tokens,
              SUM(cached_tokens) as cached_tokens
       FROM token_usage
       WHERE run_id = ?
       GROUP BY source`
    )
    .all(runId) as TokenSourceSummary[]

  if (rows.length === 0) return null

  return {
    input_tokens: rows.reduce((s, r) => s + r.input_tokens, 0),
    output_tokens: rows.reduce((s, r) => s + r.output_tokens, 0),
    cached_tokens: rows.reduce((s, r) => s + r.cached_tokens, 0),
    by_source: rows,
  }
}

export function getRunTokenDetail(runId: string): TokenUsageRow[] {
  return getDb()
    .prepare('SELECT * FROM token_usage WHERE run_id = ? ORDER BY ts')
    .all(runId) as TokenUsageRow[]
}
```

- [ ] **Step 5: Run tests to confirm they pass**

```bash
npx vitest run tests/unit/token-usage-sqlite.test.ts
```

Expected: all 5 tests PASS.

- [ ] **Step 6: Commit**

```bash
git add src/memory/sqlite.ts tests/unit/token-usage-sqlite.test.ts
git commit -m "feat(db): add token_usage table with insert/summary/detail functions"
```

---

## Task 2: Token parser utilities

**Files:**
- Create: `src/runtime/token-parser.ts`
- Create: `tests/unit/token-parser.test.ts`

- [ ] **Step 1: Write failing tests**

Create `tests/unit/token-parser.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { parseGeminiTokens, parseClaudeTokens } from '../../src/runtime/token-parser'

describe('parseGeminiTokens', () => {
  it('extracts token counts from valid usageMetadata JSON', () => {
    const stderr = `Some log line\n{"usageMetadata":{"promptTokenCount":1234,"candidatesTokenCount":567,"cachedContentTokenCount":89}}\n`
    const result = parseGeminiTokens(stderr)
    expect(result.input_tokens).toBe(1234)
    expect(result.output_tokens).toBe(567)
    expect(result.cached_tokens).toBe(89)
  })

  it('returns zeros when usageMetadata absent', () => {
    const result = parseGeminiTokens('no usage data here')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros on malformed JSON', () => {
    const result = parseGeminiTokens('{"usageMetadata": broken json}')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('handles missing cachedContentTokenCount gracefully', () => {
    const stderr = `{"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":50}}`
    const result = parseGeminiTokens(stderr)
    expect(result.input_tokens).toBe(100)
    expect(result.output_tokens).toBe(50)
    expect(result.cached_tokens).toBe(0)
  })

  it('handles empty string input', () => {
    const result = parseGeminiTokens('')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })
})

describe('parseClaudeTokens', () => {
  it('extracts token counts from stream-json result event', () => {
    const stdout = [
      '{"type":"system","subtype":"init","session_id":"abc"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}',
      '{"type":"result","subtype":"success","cost_usd":0.01,"usage":{"input_tokens":500,"output_tokens":200,"cache_creation_input_tokens":0,"cache_read_input_tokens":80}}',
    ].join('\n')
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(500)
    expect(result.output_tokens).toBe(200)
    expect(result.cached_tokens).toBe(80)
  })

  it('returns zeros when no result event in stdout', () => {
    const result = parseClaudeTokens('{"type":"system","subtype":"init"}')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('returns zeros on empty stdout', () => {
    const result = parseClaudeTokens('')
    expect(result).toEqual({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 })
  })

  it('handles malformed lines gracefully', () => {
    const stdout = 'not json\n{"type":"result","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":0}}\n'
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(10)
    expect(result.output_tokens).toBe(5)
    expect(result.cached_tokens).toBe(0)
  })

  it('uses last result event when multiple appear', () => {
    // Defensive: picks last result event
    const stdout = [
      '{"type":"result","usage":{"input_tokens":100,"output_tokens":50,"cache_read_input_tokens":0}}',
      '{"type":"result","usage":{"input_tokens":999,"output_tokens":888,"cache_read_input_tokens":10}}',
    ].join('\n')
    const result = parseClaudeTokens(stdout)
    expect(result.input_tokens).toBe(999)
    expect(result.output_tokens).toBe(888)
    expect(result.cached_tokens).toBe(10)
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
npx vitest run tests/unit/token-parser.test.ts
```

Expected: FAIL with `Cannot find module '../../src/runtime/token-parser'`.

- [ ] **Step 3: Create `src/runtime/token-parser.ts`**

```typescript
export interface TokenCounts {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
}

const ZERO: TokenCounts = { input_tokens: 0, output_tokens: 0, cached_tokens: 0 }

/**
 * Parse Gemini CLI stderr for token usage.
 * Gemini emits a JSON line to stderr at end of run:
 *   {"usageMetadata":{"promptTokenCount":N,"candidatesTokenCount":N,"cachedContentTokenCount":N}}
 */
export function parseGeminiTokens(stderr: string): TokenCounts {
  for (const line of stderr.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.includes('usageMetadata')) continue
    try {
      const parsed = JSON.parse(trimmed) as {
        usageMetadata?: {
          promptTokenCount?: number
          candidatesTokenCount?: number
          cachedContentTokenCount?: number
        }
      }
      if (!parsed.usageMetadata) continue
      return {
        input_tokens: parsed.usageMetadata.promptTokenCount ?? 0,
        output_tokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
        cached_tokens: parsed.usageMetadata.cachedContentTokenCount ?? 0,
      }
    } catch {
      // skip malformed lines
    }
  }
  return { ...ZERO }
}

/**
 * Parse Claude CLI stdout (--output-format stream-json) for token usage.
 * Claude emits newline-delimited JSON events. The final result event contains usage:
 *   {"type":"result","usage":{"input_tokens":N,"output_tokens":N,"cache_read_input_tokens":N}}
 */
export function parseClaudeTokens(stdout: string): TokenCounts {
  let result: TokenCounts = { ...ZERO }
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as {
        type?: string
        usage?: {
          input_tokens?: number
          output_tokens?: number
          cache_read_input_tokens?: number
        }
      }
      if (parsed.type === 'result' && parsed.usage) {
        result = {
          input_tokens: parsed.usage.input_tokens ?? 0,
          output_tokens: parsed.usage.output_tokens ?? 0,
          cached_tokens: parsed.usage.cache_read_input_tokens ?? 0,
        }
      }
    } catch {
      // skip malformed lines
    }
  }
  return result
}
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
npx vitest run tests/unit/token-parser.test.ts
```

Expected: all 10 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/token-parser.ts tests/unit/token-parser.test.ts
git commit -m "feat(runtime): add token parsers for Gemini stderr and Claude stream-json stdout"
```

---

## Task 3: Harness integration — capture and store tokens

**Files:**
- Modify: `src/runtime/harness.ts`

No new test file — integration behavior is covered by existing session tests. Verification: manual inspection + run all unit tests.

- [ ] **Step 1: Open `src/runtime/harness.ts` and add imports at the top**

Add after the existing imports:

```typescript
import { parseGeminiTokens, parseClaudeTokens } from './token-parser'
import { insertTokenUsage } from '../memory/sqlite'
```

- [ ] **Step 2: Remove 10-chunk stderr cap and add stdout buffering**

Replace the existing stderr handler:

```typescript
    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (errChunks.length < 10) errChunks.push(chunk)
    })
```

With:

```typescript
    const errChunks: Buffer[] = []
    proc.stderr?.on('data', (chunk: Buffer) => {
      errChunks.push(chunk)
    })

    const outChunks: Buffer[] = []
    proc.stdout?.on('data', (chunk: Buffer) => {
      outChunks.push(chunk)
    })
```

- [ ] **Step 3: Parse and store tokens after `_waitForSignal` resolves**

Find the line:

```typescript
    const { reason } = await this._waitForSignal(session, proc, timeoutMs)
```

Immediately after it, insert the token capture block:

```typescript
    // Capture and store token usage (best-effort — never throw)
    try {
      const stderr = Buffer.concat(errChunks).toString('utf8')
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const tokens = agent.name === 'gemini'
        ? parseGeminiTokens(stderr)
        : parseClaudeTokens(stdout)
      insertTokenUsage(session.runId, session.taskId, `subagent:${agent.name}`, tokens)
    } catch (err) {
      console.error('Warning: failed to record token usage:', err)
    }
```

- [ ] **Step 4: Update the process_exit error path to use full stderr**

The existing error path already uses `Buffer.concat(errChunks).toString('utf8').slice(0, 500)` — with the cap removed this still works. No change needed here.

- [ ] **Step 5: Run full test suite to confirm nothing broken**

```bash
npx vitest run
```

Expected: all existing tests PASS (token INSERT may fail gracefully since test sessions may not have a real `runId` in DB — this is fine, the `try/catch` absorbs it).

- [ ] **Step 6: Commit**

```bash
git add src/runtime/harness.ts
git commit -m "feat(harness): capture subagent stdout/stderr and store token usage after run"
```

---

## Task 4: Claude agent — add stream-json output format

**Files:**
- Modify: `src/agents/claude-agent.ts`

- [ ] **Step 1: Add `--output-format stream-json` to Claude spawn args**

In `claude-agent.ts`, find the `spawn('claude', [...])` call:

```typescript
    return spawn('claude', [
      '--model', this.model,
      '--mcp-config', mcpConfig,
      '--dangerously-skip-permissions',
      '-p', prompt,
    ], {
```

Replace with:

```typescript
    return spawn('claude', [
      '--model', this.model,
      '--output-format', 'stream-json',
      '--mcp-config', mcpConfig,
      '--dangerously-skip-permissions',
      '-p', prompt,
    ], {
```

- [ ] **Step 2: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS (no tests spawn real Claude — safe change).

- [ ] **Step 3: Commit**

```bash
git add src/agents/claude-agent.ts
git commit -m "feat(agent): add --output-format stream-json to Claude spawn args for token capture"
```

---

## Task 5: `report_tokens` MCP tool

**Files:**
- Create: `src/tools/report-tokens.ts`
- Modify: `src/runtime/tool-registry.ts`
- Create: `tests/unit/tools/report-tokens.test.ts`

- [ ] **Step 1: Write failing tests**

Create `tests/unit/tools/report-tokens.test.ts`:

```typescript
import { describe, it, expect, afterAll } from 'vitest'
import { v4 as uuidv4 } from 'uuid'
import { makeReportTokens } from '../../../src/tools/report-tokens'
import { createRun, getRunTokenDetail, closeDb } from '../../../src/memory/sqlite'

describe('makeReportTokens tool', () => {
  const runId = uuidv4()

  afterAll(() => {
    closeDb()
  })

  it('inserts a harness token_usage row with null task_id', async () => {
    createRun(runId, 'test run')
    const tool = makeReportTokens(runId)

    const result = await tool(
      { input_tokens: 5000, output_tokens: 1200, cached_tokens: 300 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    expect(JSON.parse(result)).toEqual({ ok: true })

    const rows = getRunTokenDetail(runId)
    expect(rows).toHaveLength(1)
    expect(rows[0].source).toBe('harness')
    expect(rows[0].task_id).toBeNull()
    expect(rows[0].input_tokens).toBe(5000)
    expect(rows[0].output_tokens).toBe(1200)
    expect(rows[0].cached_tokens).toBe(300)
  })

  it('defaults cached_tokens to 0 when omitted', async () => {
    const runId2 = uuidv4()
    createRun(runId2, 'test run 2')
    const tool = makeReportTokens(runId2)

    await tool(
      { input_tokens: 100, output_tokens: 50 },
      { sandboxRoot: '/tmp', session: {} as never }
    )

    const rows = getRunTokenDetail(runId2)
    expect(rows[0].cached_tokens).toBe(0)
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
npx vitest run tests/unit/tools/report-tokens.test.ts
```

Expected: FAIL with `Cannot find module '../../../src/tools/report-tokens'`.

- [ ] **Step 3: Create `src/tools/report-tokens.ts`**

```typescript
import { insertTokenUsage } from '../memory/sqlite'
import type { ToolFn } from './index'

export function makeReportTokens(runId: string): ToolFn {
  return async (input) => {
    const { input_tokens, output_tokens, cached_tokens = 0 } = input as {
      input_tokens: number
      output_tokens: number
      cached_tokens?: number
    }
    insertTokenUsage(runId, null, 'harness', { input_tokens, output_tokens, cached_tokens })
    return JSON.stringify({ ok: true })
  }
}
```

- [ ] **Step 4: Run tests to confirm they pass**

```bash
npx vitest run tests/unit/tools/report-tokens.test.ts
```

Expected: both tests PASS.

- [ ] **Step 5: Register `report_tokens` in `tool-registry.ts`**

In `src/runtime/tool-registry.ts`, add the import at the top:

```typescript
import { makeReportTokens } from '../tools/report-tokens'
```

In `assembleWithCoordination`, add an entry to the tools Map after `['session_read', ...]`:

```typescript
      ['report_tokens', {
        fn: makeReportTokens(runId),
        definition: {
          name: 'report_tokens',
          description: 'Record token usage for the harness orchestrator session. Call after a run completes.',
          inputSchema: {
            type: 'object',
            properties: {
              input_tokens: { type: 'number', description: 'Input tokens consumed' },
              output_tokens: { type: 'number', description: 'Output tokens generated' },
              cached_tokens: { type: 'number', description: 'Cached tokens read (optional, defaults to 0)' },
            },
            required: ['input_tokens', 'output_tokens'],
          },
        },
      }],
```

- [ ] **Step 6: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS.

- [ ] **Step 7: Commit**

```bash
git add src/tools/report-tokens.ts src/runtime/tool-registry.ts tests/unit/tools/report-tokens.test.ts
git commit -m "feat(tools): add report_tokens MCP tool for harness orchestrator self-reporting"
```

---

## Task 6: `chanakya tokens <run-id>` command

**Files:**
- Create: `src/cli/commands/tokens.ts`
- Modify: `src/cli/index.ts`

- [ ] **Step 1: Create `src/cli/commands/tokens.ts`**

```typescript
import chalk from 'chalk'
import { getRun, getRunTokenDetail } from '../../memory/sqlite'
import type { TokenUsageRow } from '../../memory/sqlite'

function fmt(n: number): string {
  return n.toLocaleString('en-US')
}

function col(s: string, width: number): string {
  return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length)
}

export function tokensCommand(runId: string): void {
  const run = getRun(runId)
  if (!run) {
    console.error(chalk.red(`Run not found: ${runId}`))
    process.exit(1)
  }

  const rows = getRunTokenDetail(runId)
  if (rows.length === 0) {
    console.log(chalk.dim(`No token data for run ${runId}`))
    return
  }

  const SEP = '─'.repeat(72)
  console.log(chalk.cyan(`\nToken usage — run ${runId}`))
  console.log(SEP)
  console.log(
    `${col('task', 18)} ${col('source', 20)} ${col('in', 9)} ${col('out', 9)} cached`
  )
  console.log(SEP)

  let totalIn = 0
  let totalOut = 0
  let totalCached = 0

  for (const row of rows) {
    const taskLabel = row.task_id ? row.task_id.slice(0, 14) : '(harness)'
    console.log(
      `${col(taskLabel, 18)} ${col(row.source, 20)} ${col(fmt(row.input_tokens), 9)} ${col(fmt(row.output_tokens), 9)} ${fmt(row.cached_tokens)}`
    )
    totalIn += row.input_tokens
    totalOut += row.output_tokens
    totalCached += row.cached_tokens
  }

  console.log(SEP)
  console.log(
    chalk.bold(
      `${col('TOTAL', 18)} ${col('', 20)} ${col(fmt(totalIn), 9)} ${col(fmt(totalOut), 9)} ${fmt(totalCached)}`
    )
  )
  console.log()
}
```

- [ ] **Step 2: Register command in `src/cli/index.ts`**

Add import at the top of `src/cli/index.ts`:

```typescript
import { tokensCommand } from './commands/tokens'
```

Add command registration after the `run-parallel` command block, before `program.parseAsync`:

```typescript
program
  .command('tokens <run-id>')
  .description('Show detailed token usage breakdown for a run')
  .action((runId: string) => {
    tokensCommand(runId)
  })
```

- [ ] **Step 3: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS.

- [ ] **Step 4: Smoke test the command output format (no real runs needed — just confirm it handles missing run gracefully)**

```bash
node --loader ts-node/esm src/cli/index.ts tokens nonexistent-run-id 2>&1 || true
```

Expected output: `Run not found: nonexistent-run-id`

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/tokens.ts src/cli/index.ts
git commit -m "feat(cli): add chanakya tokens command for per-task/per-source token breakdown"
```

---

## Task 7: Integrate token summary into `chanakya status`

**Files:**
- Modify: `src/cli/commands/status.ts`

- [ ] **Step 1: Add import to `src/cli/commands/status.ts`**

Find the existing import line:

```typescript
import { listRuns as listRunsFromDb, getRun, getRunTasks } from '../../memory/sqlite'
```

Replace with:

```typescript
import { listRuns as listRunsFromDb, getRun, getRunTasks, getRunTokenSummary } from '../../memory/sqlite'
```

- [ ] **Step 2: Add token summary line in `showRunDetail`**

Find the closing `console.log()` at the end of `showRunDetail`:

```typescript
  console.log()
}
```

Insert the token summary block before it:

```typescript
  const tokenSummary = getRunTokenSummary(runId)
  if (tokenSummary) {
    const sourceStr = tokenSummary.by_source
      .map(s => `${s.source} ×${s.count}`)
      .join(', ')
    console.log(
      `  Tokens: ${tokenSummary.input_tokens.toLocaleString('en-US')} in` +
      ` / ${tokenSummary.output_tokens.toLocaleString('en-US')} out` +
      ` / ${tokenSummary.cached_tokens.toLocaleString('en-US')} cached` +
      `  (${sourceStr})`
    )
  }

  console.log()
}
```

- [ ] **Step 3: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS.

- [ ] **Step 4: Commit**

```bash
git add src/cli/commands/status.ts
git commit -m "feat(cli): add token summary line to chanakya status run detail"
```

---

## Task 8: Final validation

- [ ] **Step 1: Run complete test suite and confirm green**

```bash
npx vitest run
```

Expected: all tests PASS, no failures.

- [ ] **Step 2: TypeScript type-check**

```bash
npx tsc --noEmit
```

Expected: no errors.

- [ ] **Step 3: Commit if any lint/type fixes needed, then push branch and open PR**

```bash
git push origin HEAD
```

---

## Self-Review Notes

- `insertTokenUsage` called with `{ input_tokens, output_tokens, cached_tokens }` shape consistently across Task 1 (sqlite), Task 3 (harness), Task 5 (tool)
- `getRunTokenSummary` returns `TokenSummary | null` — `status.ts` checks for null before rendering
- `getRunTokenDetail` returns `TokenUsageRow[]` — `tokens.ts` uses `TokenUsageRow` type from same import
- `makeReportTokens` closes over `runId`, returns `ToolFn` — matches existing factory pattern (`makeGetTaskStatus`, `makeRegisterTask`)
- `agent.name` values: `'gemini'` and `'claude-code'` → sources `'subagent:gemini'` and `'subagent:claude-code'`
- Token INSERT is wrapped in try/catch in harness — parse failure never breaks a run
- `CHANAKYA_DB_PATH=':memory:'` in vitest config → all sqlite tests use in-memory DB, no file cleanup needed beyond `closeDb()`
