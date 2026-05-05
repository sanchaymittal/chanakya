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
import { dispatch } from '../src/tools/dispatch.js'
import { tail } from '../src/tools/tail.js'
import { _resetForTests } from '../src/subagent-store.js'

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
    })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    const { events, terminalReached } = await pollUntilTerminal(subagentId)
    expect(terminalReached).toBe(true)

    const types = events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_ok')
    // codex typically emits at least one tool_call (command_execution or file_change)
    expect(types).toContain('tool_call')

    expect(existsSync(outputFile)).toBe(true)
    const content = readFileSync(outputFile, 'utf8')
    expect(content).toMatch(/hello cnk/)
  }, 200_000)
})
