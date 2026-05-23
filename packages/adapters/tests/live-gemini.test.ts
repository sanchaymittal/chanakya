/**
 * Tier-2 live smoke. Real gemini CLI subprocess. Requires `gemini` on PATH
 * AND `~/.gemini/` OAuth dir OR `GEMINI_API_KEY`. Skip in CI.
 *
 * Run with:
 *   CNK_LIVE_SMOKE=1 npx vitest run tests/live-gemini.test.ts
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

function hasGeminiCli(): boolean {
  try {
    execFileSync('gemini', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const HAS_AUTH =
  existsSync(join(homedir(), '.gemini')) || Boolean(process.env.GEMINI_API_KEY)
const HAS_CLI = hasGeminiCli()

const describeIfLive = LIVE && HAS_AUTH && HAS_CLI ? describe : describe.skip

let tmpHome: string
let tmpCwd: string
let outputFile: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-live-home-'))
  tmpCwd = mkdtempSync(join(tmpdir(), 'cnk-live-cwd-'))
  process.env.CNK_HOME = tmpHome
  outputFile = join(tmpCwd, 'cnk-gemini-smoke.txt')
  _resetForTests()
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  rmSync(tmpCwd, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

async function pollUntilTerminal(
  subagentId: string,
  timeoutMs = 240_000,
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

describeIfLive('tier-2 live gemini smoke', () => {
  it('dispatches a real gemini CLI turn and writes the requested file', async () => {
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk' (no quotes, no newline padding) to the absolute path ${outputFile}. Use a shell command if needed. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'gemini',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-gemini-smoke'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')

    if (!existsSync(outputFile)) {
      // eslint-disable-next-line no-console
      console.log('DEBUG events:', JSON.stringify(events.map(e => e.event), null, 2))
    }

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk/)

    // Harvest contract assertions — Tasks 3-6 output
    const agentEvents: AgentEvent[] = events
      .map((e) => e.event)
      .filter((p): p is AgentEvent => p.type !== 'subagent_started')

    const sessionUsage = agentEvents.find(
      (e): e is Extract<AgentEvent, { type: 'usage' }> =>
        e.type === 'usage' && e.sessionLevel === true,
    )
    expect(sessionUsage).toBeDefined()
    expect(sessionUsage!.serviceTier).toBe('free-oauth')
    expect(sessionUsage!.costUsd).toBe(0)
    expect(typeof sessionUsage!.sessionId).toBe('string')
    expect(sessionUsage!.sessionId!.length).toBeGreaterThan(0)
    expect(typeof sessionUsage!.model).toBe('string')
    expect(sessionUsage!.model!.length).toBeGreaterThan(0)
    expect(typeof sessionUsage!.durationMs).toBe('number')
    expect(sessionUsage!.inputTokens).toBeGreaterThan(0)

    const done = agentEvents.find((e) => e.type === 'done') as Extract<AgentEvent, { type: 'done' }>
    expect(done).toBeDefined()
    // Free-tier 0.38.1 emits a final non-empty assistant message for any successful prompt.
    expect(done.summary.length).toBeGreaterThan(0)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-gemini-smoke.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 260_000)
})
