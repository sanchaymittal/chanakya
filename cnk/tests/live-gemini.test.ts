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
import { dispatch } from '../src/tools/dispatch.js'
import { tail } from '../src/tools/tail.js'
import { _resetForTests } from '../src/subagent-store.js'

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
  }, 260_000)
})
