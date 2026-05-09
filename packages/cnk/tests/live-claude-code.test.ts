/**
 * Tier-2 live smoke. Real claude-code SDK call. Requires ~/.claude/
 * (Claude Pro/Max OAuth) OR ANTHROPIC_API_KEY env var. Skip in CI.
 *
 * Run with:
 *   CNK_LIVE_SMOKE=1 npx vitest run tests/live-claude-code.test.ts
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { dispatch } from '../src/tools/dispatch.js'
import { tail } from '../src/tools/tail.js'
import { _resetForTests } from '../src/subagent-store.js'
import { makeNotifyForTest } from './helpers/notify.js'

const LIVE = process.env.CNK_LIVE_SMOKE === '1'
const HAS_AUTH =
  existsSync(join(homedir(), '.claude')) ||
  Boolean(process.env.ANTHROPIC_API_KEY)

const describeIfLive = LIVE && HAS_AUTH ? describe : describe.skip

let tmpHome: string
let tmpCwd: string
let outputFile: string
let notifyFile: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-live-home-'))
  tmpCwd = mkdtempSync(join(tmpdir(), 'cnk-live-cwd-'))
  process.env.CNK_HOME = tmpHome
  outputFile = join(tmpCwd, 'cnk-claude-smoke.txt')
  notifyFile = join(tmpHome, 'cnk-live-notify.json')
  _resetForTests()
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  rmSync(tmpCwd, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

async function pollUntilTerminal(
  subagentId: string,
  timeoutMs = 180_000,
  intervalMs = 1_500,
): Promise<{ events: ReturnType<typeof tail>['events']; terminalReached: boolean }> {
  const deadline = Date.now() + timeoutMs
  let cursor = 0
  const all: ReturnType<typeof tail>['events'] = []
  while (Date.now() < deadline) {
    const r = tail({ subagentId, since: cursor, limit: 1000 })
    all.push(...r.events)
    cursor = r.nextCursor
    if (r.terminalReached) return { events: all, terminalReached: true }
    await new Promise((res) => setTimeout(res, intervalMs))
  }
  return { events: all, terminalReached: false }
}

describeIfLive('tier-2 live claude-code smoke', () => {
  it('dispatches a real claude-code turn and writes the requested file', async () => {
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk' (no quotes, no newline padding) to the absolute path ${outputFile} using the Write tool. After writing, verify by reading the file back with the Read tool. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'claude-code',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-cc-smoke'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')
    expect(types).toContain('tool_call')

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk/)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-cc-smoke.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)

  it('permissionMode=plan reaches terminal (plan mode rejects / refuses writes)', async () => {
    // Note: In plan mode the SDK prompts for approval before edits. In headless
    // dispatch the agent may refuse the write, produce an isError tool_result,
    // or emit a refusal message — all are acceptable terminal outcomes.
    const planFile = join(tmpCwd, 'cnk-plan-mode-test.txt')
    const { subagentId } = dispatch({
      intent: `Write the exact text 'plan-test' to the absolute path ${planFile} using the Write tool.`,
      agent: 'claude-code',
      cwd: tmpCwd,
      permissionMode: 'plan',
      notify: makeNotifyForTest(tmpHome, '-cc-plan'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId, 180_000)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types).toContain('agent_init_ok')

    // In plan mode the agent either:
    // (a) writes with approval → file exists (unexpected in headless, but allowed)
    // (b) refuses or errors → file absent, and events contain isError or message
    const fileWritten = existsSync(planFile)
    if (!fileWritten) {
      // At least one of: isError tool_result, an error event, or a refusal message
      const hasIsError = events.some(
        (e) => e.event.type === 'tool_result' && (e.event as { isError?: boolean }).isError === true,
      )
      const hasError = types.some((t) => t === 'error')
      const hasMessage = events.some(
        (e) => e.event.type === 'message',
      )
      expect(hasIsError || hasError || hasMessage).toBe(true)
    }

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-cc-plan.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)

  it('emits paired tool_call + tool_result events with matching callId', async () => {
    const { subagentId } = dispatch({
      intent: `List files in the current directory using the Bash tool with command "ls -la". Do not write any files. Do not commit.`,
      agent: 'claude-code',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-cc-tools'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const toolCalls = events
      .filter((e) => e.event.type === 'tool_call')
      .map((e) => e.event as { type: 'tool_call'; callId: string; name: string; args: Record<string, unknown> })

    const toolResults = events
      .filter((e) => e.event.type === 'tool_result')
      .map((e) => e.event as { type: 'tool_result'; callId: string; result: unknown; isError?: boolean })

    // At least one tool_call must be present
    expect(toolCalls.length).toBeGreaterThanOrEqual(1)

    // At least one tool_result must be present
    expect(toolResults.length).toBeGreaterThanOrEqual(1)

    // Counts roughly paired (within 1)
    expect(Math.abs(toolCalls.length - toolResults.length)).toBeLessThanOrEqual(1)

    // Each tool_result must have a callId that matches a tool_call
    const callIds = new Set(toolCalls.map((e) => e.callId))
    for (const tr of toolResults) {
      expect(tr.callId).toBeTruthy()
      expect(callIds.has(tr.callId)).toBe(true)
    }

    // tool_result.result must be non-empty
    for (const tr of toolResults) {
      const r = tr.result
      if (typeof r === 'string') {
        expect(r.length).toBeGreaterThan(0)
      } else if (Array.isArray(r)) {
        expect(r.length).toBeGreaterThan(0)
      } else {
        // result is neither string nor array — fail with context
        expect(typeof r).toMatch(/^(string|object)$/)
      }
    }

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-cc-tools.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)
})
