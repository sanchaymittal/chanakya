/**
 * Tier-2 live smoke. Real Antigravity sidecar call. Requires a running
 * Antigravity sidecar (~/.gemini/antigravity or legacy ~/.antigravity present).
 * Skip in CI.
 *
 * Run with:
 *   CNK_LIVE_SMOKE=1 npx vitest run tests/live-antigravity.test.ts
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
  existsSync(join(homedir(), '.gemini', 'antigravity')) ||
  existsSync(join(homedir(), '.antigravity'))

const describeIfLive = LIVE && HAS_AUTH ? describe : describe.skip

let tmpHome: string
let tmpCwd: string
let outputFile: string

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-live-ag-home-'))
  tmpCwd = mkdtempSync(join(tmpdir(), 'cnk-live-ag-cwd-'))
  process.env.CNK_HOME = tmpHome
  outputFile = join(tmpCwd, 'cnk-ag-smoke.txt')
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

describeIfLive('tier-2 live antigravity smoke', () => {
  it('dispatches a real antigravity turn and writes the requested file', async () => {
    const { subagentId } = dispatch({
      intent: `Write the exact text 'hello cnk-ag' (no quotes, no newline padding) to the absolute path ${outputFile}. After writing, verify by reading the file back. Do not modify any other files. Do not commit. Do not create a PR.`,
      agent: 'antigravity',
      cwd: tmpCwd,
      notify: makeNotifyForTest(tmpHome, '-ag-smoke'),
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk-ag/)

    // Assert notify-file CE delivery end-to-end
    const notifyPath = join(tmpHome, 'cnk-test-ag-smoke.json')
    expect(existsSync(notifyPath), 'notify-file must be populated with terminal CE').toBe(true)
    const ce = JSON.parse(readFileSync(notifyPath, 'utf8').trim())
    expect(ce.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(ce.subject).toBe(subagentId)
  }, 200_000)
})
