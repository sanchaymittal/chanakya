/**
 * Tests for the new usage command behavior (post-M.4 redesign).
 * The old usage command tested against claude-adapter/gemini-adapter mocks;
 * the new command routes through run-aggregator which reads from SQLite.
 *
 * These tests verify: --json flag produces correct shape, --last flag works.
 */
import { expect, test, vi, beforeEach } from 'vitest'
import { usageCommand } from '../../src/cli/commands/usage'
import { createRun, appendEvent } from '../../src/memory/sqlite'

const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

beforeEach(() => {
  consoleLogSpy.mockClear()
})

test('--json output has ChanakyaRunUsage shape', async () => {
  const runId = `usage-cmd-json-${Date.now()}`
  createRun(runId, 'test intent for usage cmd', 'main')
  appendEvent(runId, 'agent_started', { agent: 'claude-code', mcpUrl: 'http://localhost:9000', ts: new Date().toISOString() })
  appendEvent(runId, 'task_complete', { summary: 'done' })

  const cmd = usageCommand()
  await cmd.parseAsync(['node', 'usage', '--json', '--last', '50'])

  expect(consoleLogSpy).toHaveBeenCalled()
  const output = JSON.parse(consoleLogSpy.mock.calls[0]![0])

  // Must be an array
  expect(Array.isArray(output)).toBe(true)

  // Find our seeded run
  const run = output.find((r: any) => r.runId === runId)
  expect(run).toBeDefined()

  // Shape checks
  expect(typeof run.runId).toBe('string')
  expect(typeof run.intent).toBe('string')
  expect(Array.isArray(run.attempts)).toBe(true)
  expect(typeof run.totalCostUSD).toBe('number')
  expect(typeof run.totalInputTokens).toBe('number')
  expect(typeof run.totalOutputTokens).toBe('number')
  expect(typeof run.totalCachedTokens).toBe('number')
})

test('--last limits number of runs in JSON output', async () => {
  // Seed 3 runs
  for (let i = 0; i < 3; i++) {
    const rid = `usage-cmd-limit-${Date.now()}-${i}`
    createRun(rid, `intent ${i}`, 'main')
  }

  const cmd = usageCommand()
  await cmd.parseAsync(['node', 'usage', '--json', '--last', '2'])

  expect(consoleLogSpy).toHaveBeenCalled()
  const output = JSON.parse(consoleLogSpy.mock.calls[0]![0])
  expect(Array.isArray(output)).toBe(true)
  expect(output.length).toBeLessThanOrEqual(2)
})

test('text summary renders without error', async () => {
  const runId = `usage-cmd-text-${Date.now()}`
  createRun(runId, 'text summary test run', 'main')
  appendEvent(runId, 'agent_started', { agent: 'gemini', mcpUrl: 'http://localhost:9000', ts: new Date().toISOString() })
  appendEvent(runId, 'task_complete', { summary: 'ok' })

  const cmd = usageCommand()
  // --last explicitly set triggers text mode
  await cmd.parseAsync(['node', 'usage', '--last', '5'])

  // Should have printed something
  expect(consoleLogSpy).toHaveBeenCalled()
  const output = consoleLogSpy.mock.calls.map((c: any) => c[0]).join('\n')
  expect(output).toContain('Chanakya Usage')
})
