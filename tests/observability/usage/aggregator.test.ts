/**
 * Aggregator test: seeds in-memory SQLite with a 3-cascade run scenario,
 * verifies attempts are returned in order with correct outcomes.
 *
 * Provider token discovery is bypassed here (no session files in tmpdir),
 * so token costs come from the SQLite token_usage fallback or are 0.
 */
import { expect, test, beforeEach } from 'vitest'
import { createRun, updateRunState, appendEvent, insertTokenUsage } from '../../../src/memory/sqlite'
import { aggregateUsage } from '../../../src/observability/usage/run-aggregator'

// vitest.config.ts sets CHANAKYA_DB_PATH=:memory: so no file I/O

function seed3CascadeRun() {
  const runId = `test-run-${Date.now()}`
  const now = new Date()

  createRun(runId, 'implement a new REST endpoint', 'main')
  updateRunState(runId, 'completed')

  const t0 = new Date(now.getTime() - 20 * 60_000)
  const t1 = new Date(now.getTime() - 18 * 60_000)
  const t2 = new Date(now.getTime() - 15 * 60_000)
  const t3 = new Date(now.getTime() - 12 * 60_000)
  const t4 = new Date(now.getTime() - 10 * 60_000)
  const t5 = new Date(now.getTime() - 8 * 60_000)
  const t6 = new Date(now.getTime() - 5 * 60_000)

  // Attempt 1: claude-code → task_failed
  appendEvent(runId, 'agent_started', { agent: 'claude-code', mcpUrl: 'http://127.0.0.1:9000', ts: t0.toISOString() })
  appendEvent(runId, 'tool_call', { tool: 'read_file' })
  appendEvent(runId, 'tool_call', { tool: 'write_file' })
  appendEvent(runId, 'task_failed', { reason: 'rate limit' })

  // Attempt 2: antigravity → idle_killed (salvage:skipped)
  appendEvent(runId, 'agent_started', { agent: 'antigravity', mcpUrl: 'http://127.0.0.1:9001', ts: t2.toISOString() })
  appendEvent(runId, 'salvage:skipped', { reason: 'no-commits-and-no-allowlist' })

  // Attempt 3: opencode → task_complete
  appendEvent(runId, 'agent_started', { agent: 'opencode', mcpUrl: 'http://127.0.0.1:9002', ts: t4.toISOString() })
  appendEvent(runId, 'tool_call', { tool: 'bash' })
  appendEvent(runId, 'tool_call', { tool: 'edit' })
  appendEvent(runId, 'tool_call', { tool: 'bash' })
  appendEvent(runId, 'task_complete', { summary: 'Done! Endpoint implemented.' })

  // Insert some token usage so fallback path is exercised
  insertTokenUsage(runId, null, 'subagent:claude-code', { input_tokens: 45000, output_tokens: 1100, cached_tokens: 26600 })
  insertTokenUsage(runId, null, 'subagent:opencode', { input_tokens: 8400, output_tokens: 2100, cached_tokens: 0 })

  return runId
}

beforeEach(() => {
  // In-memory DB is reset per process per vitest env (CHANAKYA_DB_PATH=:memory:)
})

test('aggregateUsage: 3-cascade run returns 3 attempts in correct order', async () => {
  const runId = seed3CascadeRun()

  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)

  expect(run).toBeDefined()
  expect(run!.intent).toBe('implement a new REST endpoint')
  expect(run!.state).toBe('completed')
  expect(run!.attempts).toHaveLength(3)

  const [a1, a2, a3] = run!.attempts

  // Attempt 1 — claude-code, failed, 2 tool calls
  expect(a1!.attemptNumber).toBe(1)
  expect(a1!.agent).toBe('claude-code')
  expect(a1!.outcome).toBe('task_failed')
  expect(a1!.toolCallCount).toBe(2)

  // Attempt 2 — antigravity, salvage_skipped, 0 tool calls
  expect(a2!.attemptNumber).toBe(2)
  expect(a2!.agent).toBe('antigravity')
  expect(a2!.outcome).toBe('salvage_skipped')
  expect(a2!.toolCallCount).toBe(0)

  // Attempt 3 — opencode, task_complete, 3 tool calls
  expect(a3!.attemptNumber).toBe(3)
  expect(a3!.agent).toBe('opencode')
  expect(a3!.outcome).toBe('task_complete')
  expect(a3!.toolCallCount).toBe(3)
})

test('aggregateUsage: totals are sum of attempts', async () => {
  const runId = seed3CascadeRun()
  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)!

  const sumCost = run.attempts.reduce((s, a) => s + a.costUSD, 0)
  const sumInput = run.attempts.reduce((s, a) => s + a.inputTokens, 0)
  const sumOutput = run.attempts.reduce((s, a) => s + a.outputTokens, 0)

  expect(run.totalCostUSD).toBeCloseTo(sumCost, 6)
  expect(run.totalInputTokens).toBe(sumInput)
  expect(run.totalOutputTokens).toBe(sumOutput)
})

test('aggregateUsage: startedAt and endedAt are set', async () => {
  const runId = seed3CascadeRun()
  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)!

  expect(run.startedAt).toBeTruthy()
  expect(run.endedAt).toBeTruthy() // completed run should have endedAt
  expect(new Date(run.startedAt).getTime()).toBeGreaterThan(0)
})

test('aggregateUsage: since filter works', async () => {
  const runId = seed3CascadeRun()
  const future = new Date(Date.now() + 1_000_000)

  const results = await aggregateUsage({ since: future, limit: 50 })
  const run = results.find(r => r.runId === runId)

  expect(run).toBeUndefined()
})

test('aggregateUsage: limit is respected', async () => {
  // Seed 2 additional runs (1 was already seeded by earlier tests in this file)
  const runA = `limit-test-a-${Date.now()}`
  const runB = `limit-test-b-${Date.now() + 1}`
  createRun(runA, 'run a', 'main')
  createRun(runB, 'run b', 'main')

  const results = await aggregateUsage({ limit: 2 })
  expect(results.length).toBeLessThanOrEqual(2)
})

test('aggregateUsage: single run no attempts still returns run', async () => {
  const runId = `empty-run-${Date.now()}`
  createRun(runId, 'do nothing', 'main')

  const results = await aggregateUsage({ limit: 50 })
  const run = results.find(r => r.runId === runId)

  expect(run).toBeDefined()
  expect(run!.attempts).toHaveLength(0)
  expect(run!.totalCostUSD).toBe(0)
})
