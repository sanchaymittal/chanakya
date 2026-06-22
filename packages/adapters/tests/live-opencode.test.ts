/**
 * Tier-2 live smoke. Real OpenCode SDK call with a locally spawned server.
 * Requires OpenCode to be configured (~/.opencode or ~/.config/opencode).
 * Skip in CI — set CNK_LIVE_SMOKE=1 to run manually.
 *
 * Run with:
 *   CNK_LIVE_SMOKE=1 npx vitest run tests/live-opencode.test.ts
 *
 * Zombie risk note:
 *   The adapter calls server.close() in its finally block to release the
 *   event-loop handle, and also passes the AbortController signal to
 *   createOpencodeServer so abort() triggers server self-close. In practice
 *   no zombie `opencode serve` processes should persist after the test, but
 *   if the process is killed mid-test (SIGKILL, not SIGTERM) the server may
 *   linger. Clean up with:
 *     pgrep -af 'opencode' | grep serve | awk '{print $1}' | xargs kill -9
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { dispatch } from '../../daemon/src/execution/dispatch.js'
import { tail } from '../../daemon/src/execution/tail.js'
import { _resetForTests } from '../../storage/src/subagent-store.js'
import { makeNotifyForTest } from './helpers/notify.js'

const LIVE = process.env.CNK_LIVE_SMOKE === '1'
const HAS_AUTH =
  existsSync(join(homedir(), '.opencode')) ||
  existsSync(join(homedir(), '.config', 'opencode'))

const describeIfLive = LIVE && HAS_AUTH ? describe : describe.skip

let tmpHome: string
let tmpCwd: string
let outputFile: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-live-oc-home-'))
  tmpCwd = mkdtempSync(join(tmpdir(), 'cnk-live-oc-cwd-'))
  process.env.CNK_HOME = tmpHome
  outputFile = join(tmpCwd, 'cnk-oc-smoke.txt')
  _resetForTests()
})

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true })
  rmSync(tmpCwd, { recursive: true, force: true })
  delete process.env.CNK_HOME
  // Note: if server.close() in the adapter fails for any reason, a zombie
  // opencode server may persist on an ephemeral port. The adapter's finally
  // block and AbortController.signal wiring mitigate this, but if you see
  // lingering processes after test failure, run:
  //   pgrep -af 'opencode' | grep serve | awk '{print $1}' | xargs kill -9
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

describeIfLive('tier-2 live opencode smoke', () => {
  it('dispatches a real opencode turn and writes the requested file', async () => {
    // DEFAULT_MODEL = opencode/nemotron-3-ultra-free (free zen tier; no billing).
    // Override via CNK_LIVE_OPENCODE_MODEL for paid models (e.g.
    // opencode/claude-sonnet-4-6, anthropic/claude-sonnet-4-6).
    const model = process.env.CNK_LIVE_OPENCODE_MODEL
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk-oc' (no quotes, no newline padding) to the absolute path ${outputFile}. After writing, verify by reading the file back. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'opencode',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-oc-smoke'),
      ...(model ? { model } : {}),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk-oc/)

    // D10 — terminal usage event must carry full canonical shape.
    // Single most important regression-defence per spec §3 D10: without these
    // assertions, the next translate-path drift rides through silently.
    const usageEvent = events.find(
      (e) =>
        e.event.type === 'usage' &&
        (e.event as { sessionLevel?: boolean }).sessionLevel === true,
    )
    expect(usageEvent, 'session-level usage event must be emitted at terminal').toBeDefined()
    const usage = usageEvent!.event as {
      type: 'usage'
      inputTokens: number
      outputTokens: number
      cachedTokens: number
      cacheCreationInputTokens?: number
      reasoningOutputTokens?: number
      costUsd?: number
      durationMs?: number
      stopReason?: string
      model?: string
      sessionId?: string
      serviceTier?: string
      sessionLevel?: boolean
    }
    expect(usage.inputTokens).toBeGreaterThan(0)
    expect(typeof usage.outputTokens).toBe('number')
    expect(typeof usage.cachedTokens).toBe('number')
    expect(typeof usage.cacheCreationInputTokens).toBe('number')
    expect(typeof usage.reasoningOutputTokens).toBe('number')
    expect(typeof usage.costUsd).toBe('number')
    expect(typeof usage.durationMs).toBe('number')
    expect(usage.durationMs!).toBeGreaterThanOrEqual(0)
    expect(usage.stopReason).toBeTruthy()
    expect(usage.model).toMatch(/^[a-z0-9-]+\/[a-z0-9.\-]+$/i)
    expect(usage.sessionId).toMatch(/^ses_/)
    expect(typeof usage.serviceTier).toBe('string')

    // D10 — done.summary harvested from last assistant text part.
    const doneEvent = events.find((e) => e.event.type === 'done')
    expect(doneEvent, 'done event must be emitted').toBeDefined()
    const done = doneEvent!.event as { type: 'done'; summary: string }
    expect(done.summary.length).toBeGreaterThan(0)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-oc-smoke.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)
})
