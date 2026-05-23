/**
 * Tier-2 live smoke. Real codex SDK call. Requires ~/.codex/auth.json
 * (ChatGPT-tier subscription) OR OPENAI_API_KEY env var. Skip in CI.
 *
 * Run with:
 *   CNK_LIVE_SMOKE=1 npx vitest run tests/live-codex.test.ts
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { dispatch } from '../../daemon/src/execution/dispatch.js'
import { tail } from '../../daemon/src/execution/tail.js'
import { _resetForTests } from '../../storage/src/subagent-store.js'
import type { AgentEvent } from '../src/adapter.js'
import { makeNotifyForTest } from './helpers/notify.js'

const LIVE = process.env.CNK_LIVE_SMOKE === '1'
const HAS_AUTH =
  existsSync(join(homedir(), '.codex', 'auth.json')) ||
  Boolean(process.env.OPENAI_API_KEY)

const describeIfLive = LIVE && HAS_AUTH ? describe : describe.skip

let tmpHome: string
let tmpCwd: string
let outputFile: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-live-home-'))
  tmpCwd = mkdtempSync(join(tmpdir(), 'cnk-live-cwd-'))
  // codex requires a git repo by default
  execFileSync('git', ['init', '-q'], { cwd: tmpCwd })
  execFileSync('git', ['config', 'user.email', 'test@cnk.local'], { cwd: tmpCwd })
  execFileSync('git', ['config', 'user.name', 'cnk-test'], { cwd: tmpCwd })
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init', '-q'], { cwd: tmpCwd })

  process.env.CNK_HOME = tmpHome
  outputFile = join(tmpCwd, 'cnk-codex-smoke.txt')
  _resetForTests()
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  rmSync(tmpCwd, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

/** Patterns that indicate quota exhaustion or auth failure — live tests skip on these. */
const QUOTA_OR_AUTH_PATTERNS = [
  /usage limit/i,
  /upgrade to plus/i,
  /quota/i,
  /unauthorized/i,
  /api key/i,
  /authentication/i,
]

function isQuotaOrAuthError(events: ReturnType<typeof tail>['events']): string | null {
  for (const e of events) {
    const ev = e.event as AgentEvent
    if (ev.type === 'error' && QUOTA_OR_AUTH_PATTERNS.some((p) => p.test(ev.message))) {
      return ev.message
    }
  }
  return null
}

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

describeIfLive('tier-2 live codex smoke', () => {
  it('dispatches a real codex turn and writes the requested file', async () => {
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk' (no quotes, no newline) to a file named cnk-codex-smoke.txt in the current working directory. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'codex',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-codex-smoke'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const quotaMsg = isQuotaOrAuthError(events)
    if (quotaMsg) {
      console.warn(`[SKIP] codex quota/auth error — live assertions skipped: ${quotaMsg}`)
      return
    }

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')
    // codex typically emits at least one tool_call (command_execution or file_change)
    expect(types).toContain('tool_call')

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk/)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-codex-smoke.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)

  it('command_execution intent emits paired tool_call + tool_result with matching callId', async () => {
    const { subagentId } = dispatch({
      intent: `Run the shell command: echo hello-cnk-tool-result
Output the result and stop. Do not create any files. Do not commit.`,
      agent: 'codex',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-codex-tools'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const quotaMsg = isQuotaOrAuthError(events)
    if (quotaMsg) {
      console.warn(`[SKIP] codex quota/auth error — live assertions skipped: ${quotaMsg}`)
      return
    }

    const agentEvents = events.map((e) => e.event as AgentEvent)
    const toolCalls = agentEvents.filter(
      (e): e is Extract<AgentEvent, { type: 'tool_call' }> => e.type === 'tool_call',
    )
    const toolResults = agentEvents.filter(
      (e): e is Extract<AgentEvent, { type: 'tool_result' }> => e.type === 'tool_result',
    )

    // Must have at least one tool_call emitted
    expect(toolCalls.length).toBeGreaterThanOrEqual(1)

    // Must have at least one paired tool_result
    expect(toolResults.length).toBeGreaterThanOrEqual(1)

    // Every tool_result must have a matching tool_call with same callId
    const callIds = new Set(toolCalls.map((e) => e.callId))
    for (const tr of toolResults) {
      expect(callIds.has(tr.callId), `tool_result callId ${tr.callId} has no matching tool_call`).toBe(true)
    }

    // Counts roughly paired: at least as many tool_results as tool_calls / 2
    expect(toolResults.length).toBeGreaterThanOrEqual(Math.floor(toolCalls.length / 2))

    // At least one tool_result result contains the expected output string
    const bashResults = toolResults.filter((tr) => {
      const r = tr.result as Record<string, unknown> | null
      return typeof r?.output === 'string' && (r.output as string).includes('hello-cnk-tool-result')
    })
    expect(
      bashResults.length,
      'Expected at least one tool_result with output containing "hello-cnk-tool-result"',
    ).toBeGreaterThanOrEqual(1)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-codex-tools.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)
})
