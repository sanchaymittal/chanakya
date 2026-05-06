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
import { dispatch } from '../src/tools/dispatch.js'
import { tail } from '../src/tools/tail.js'
import { _resetForTests } from '../src/subagent-store.js'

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
    // Default model = anthropic/claude-sonnet-4-6 in the adapter, which only
    // works if the user has an anthropic-direct key in opencode auth. For
    // opencode-zen-only users, override via CNK_LIVE_OPENCODE_MODEL (e.g.
    // opencode/hy3-preview-free or opencode/claude-sonnet-4-6).
    const model = process.env.CNK_LIVE_OPENCODE_MODEL
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk-oc' (no quotes, no newline padding) to the absolute path ${outputFile}. After writing, verify by reading the file back. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'opencode',
      cwd: tmpCwd,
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
  }, 200_000)
})
