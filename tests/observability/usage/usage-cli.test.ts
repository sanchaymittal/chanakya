/**
 * Smoke test for CLI --json output shape.
 * Seeds in-memory SQLite with one run and verifies the JSON output from aggregateUsage.
 */
import { expect, test, describe } from 'vitest'
import { createRun, updateRunState, appendEvent } from '../../../src/memory/sqlite'
import { aggregateUsage } from '../../../src/observability/usage/run-aggregator'
import { chooseUsageMode } from '../../../src/cli/commands/usage'

// ---------------------------------------------------------------------------
// chooseUsageMode unit tests (C-1 + C-2)
// ---------------------------------------------------------------------------

describe('chooseUsageMode', () => {
  const makeCmd = (source: 'cli' | 'default') => ({
    getOptionValueSource: (_key: string) => source,
  })

  test('--json always wins regardless of TTY', () => {
    expect(chooseUsageMode({ json: true }, false, true)).toBe('json')
    expect(chooseUsageMode({ json: true }, false, false)).toBe('json')
    expect(chooseUsageMode({ json: true }, true, true)).toBe('json')
  })

  test('non-interactive (pipe/CI) → text mode', () => {
    // process.stdout.isTTY = false simulated via interactive=false
    expect(chooseUsageMode({}, false, false)).toBe('text')
  })

  test('--last explicitly provided → text mode even in TTY', () => {
    // C-2: chanakya usage --last 10 must not open TUI
    expect(chooseUsageMode({}, true, true)).toBe('text')
    expect(chooseUsageMode({}, true, false)).toBe('text')
  })

  test('interactive with no --last → TUI mode', () => {
    expect(chooseUsageMode({}, false, true)).toBe('tui')
  })
})

test('aggregateUsage --json shape: has required fields', async () => {
  const runId = `cli-smoke-${Date.now()}`
  createRun(runId, 'add unit tests for parser', 'main')
  updateRunState(runId, 'completed')

  appendEvent(runId, 'agent_started', { agent: 'claude-code', mcpUrl: 'http://localhost:9000', ts: new Date().toISOString() })
  appendEvent(runId, 'task_complete', { summary: 'tests added' })

  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)
  expect(run).toBeDefined()

  // Verify shape matches ChanakyaRunUsage
  expect(typeof run!.runId).toBe('string')
  expect(typeof run!.intent).toBe('string')
  expect(typeof run!.startedAt).toBe('string')
  expect(typeof run!.state).toBe('string')
  expect(Array.isArray(run!.attempts)).toBe(true)
  expect(typeof run!.totalCostUSD).toBe('number')
  expect(typeof run!.totalInputTokens).toBe('number')
  expect(typeof run!.totalOutputTokens).toBe('number')
  expect(typeof run!.totalCachedTokens).toBe('number')
})

test('aggregateUsage --json shape: attempt has required fields', async () => {
  const runId = `cli-smoke-att-${Date.now()}`
  createRun(runId, 'fix a bug', 'main')

  appendEvent(runId, 'agent_started', { agent: 'gemini', mcpUrl: 'http://localhost:9000', ts: new Date().toISOString() })
  appendEvent(runId, 'tool_call', { tool: 'read' })
  appendEvent(runId, 'task_complete', { summary: 'fixed' })

  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)!
  const attempt = run.attempts[0]!

  expect(typeof attempt.agent).toBe('string')
  expect(typeof attempt.model).toBe('string')
  expect(typeof attempt.attemptNumber).toBe('number')
  expect(attempt.attemptNumber).toBe(1)
  expect(typeof attempt.startedAt).toBe('string')
  expect(typeof attempt.endedAt).toBe('string')
  expect(typeof attempt.outcome).toBe('string')
  expect(typeof attempt.costUSD).toBe('number')
  expect(typeof attempt.inputTokens).toBe('number')
  expect(typeof attempt.outputTokens).toBe('number')
  expect(typeof attempt.cachedTokens).toBe('number')
  expect(typeof attempt.toolCallCount).toBe('number')
  expect(attempt.toolCallCount).toBe(1)
  expect(typeof attempt.durationMs).toBe('number')
})

test('aggregateUsage JSON is serializable without circular refs', async () => {
  const runId = `cli-smoke-json-${Date.now()}`
  createRun(runId, 'refactor module', 'main')

  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)!

  // Should not throw
  const json = JSON.stringify(run)
  const parsed = JSON.parse(json)
  expect(parsed.runId).toBe(runId)
})
