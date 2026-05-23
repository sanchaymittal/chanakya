/**
 * Tier-1 protocol smoke. No SDK calls, no API keys. Drives the dispatch /
 * tail / cancel tools directly against a mock adapter; validates the wire
 * contract end-to-end.
 *
 * If this fails the entire MVP architecture is wrong — pivot before
 * building further.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatch } from '../src/execution/dispatch.js'
import { tail } from '../src/execution/tail.js'
import { cancel } from '../src/execution/cancel.js'
import { MockAdapter, type AgentAdapterStartArgs, type AgentEvent } from '@sanchaymittal/cnk-adapters'
import { bootStores, closeStores } from '@sanchaymittal/cnk-event'
import { _resetForTests } from '@sanchaymittal/cnk-storage'
import { makeNotifyForTest } from './helpers/notify.js'

const UNKNOWN_SUBAGENT_ID = '00000000-0000-4000-8000-000000000000'

let tmpHome: string

beforeEach(async () => {
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-test-'))
  process.env.CNK_HOME = tmpHome
  _resetForTests()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  rmSync(tmpHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

async function waitForTerminal(subagentId: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const r = tail({ subagentId, since: 0 })
    if (r.terminalReached) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`subagent ${subagentId} did not reach terminal within ${timeoutMs}ms`)
}

describe('protocol smoke — dispatch + tail (mock adapter)', () => {
  async function waitForNotifyFile(path: string, timeoutMs = 2000): Promise<number> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      if (existsSync(path) && statSync(path).size > 0) return Date.now() - start
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error(`notify file did not appear within ${timeoutMs}ms: ${path}`)
  }

  it('mock dispatch reaches terminal notify within the readiness budget', async () => {
    const notifyPath = join(tmpHome, 'cnk-ready.json')
    const { subagentId } = dispatch({
      intent: 'readiness smoke',
      agent: 'mock',
      notify: [{ kind: 'file', path: notifyPath }],
    })

    const elapsedMs = await waitForNotifyFile(notifyPath)
    const env = JSON.parse(readFileSync(notifyPath, 'utf8').trim())

    expect(elapsedMs).toBeLessThan(2000)
    expect(env.subject).toBe(subagentId)
    expect(env.data.terminal).toBe('done')
    expect(env.data.summary).toBe('mock done')
    expect(env.data.tokenUsage).toMatchObject({ inputTokens: 100, outputTokens: 50 })
    expect(env.data.burn).toMatchObject({ adapter: 'mock', routeType: 'relay', terminalKind: 'done' })
  })

  it('dispatch returns a subagentId; tail returns the full sequence; terminalReached=true after done', async () => {
    const { subagentId } = dispatch({ intent: 'mock smoke', agent: 'mock', notify: makeNotifyForTest(tmpHome, '-smoke') })
    expect(subagentId).toMatch(/^[0-9a-f-]{36}$/)

    await waitForTerminal(subagentId)

    const r = tail({ subagentId, since: 0 })
    const types = r.events.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('agent_init_started')
    expect(types).toContain('agent_init_ok')
    expect(types).toContain('message')
    expect(types).toContain('tool_call')
    expect(types).toContain('tool_result')
    expect(types).toContain('usage')
    expect(types).toContain('done')
    expect(r.terminalReached).toBe(true)
  })

  it('tail respects the cursor — paginating through events', async () => {
    const { subagentId } = dispatch({ intent: 'mock cursor', agent: 'mock', notify: makeNotifyForTest(tmpHome, '-cursor') })
    await waitForTerminal(subagentId)

    const all = tail({ subagentId, since: 0 })
    expect(all.events.length).toBeGreaterThanOrEqual(7)

    const first = tail({ subagentId, since: 0, limit: 3 })
    expect(first.events).toHaveLength(3)
    expect(first.nextCursor).toBe(first.events[2]!.id)

    const second = tail({ subagentId, since: first.nextCursor, limit: 3 })
    expect(second.events.length).toBeGreaterThan(0)
    expect(second.events[0]!.id).toBeGreaterThan(first.nextCursor)

    // Walking past the end returns an empty slice with stable cursor.
    const past = tail({ subagentId, since: all.nextCursor })
    expect(past.events).toHaveLength(0)
  })

  it('tail on an unknown but well-formed subagentId returns an empty result, not an error', () => {
    const r = tail({ subagentId: UNKNOWN_SUBAGENT_ID, since: 0 })
    expect(r.events).toEqual([])
    expect(r.terminalReached).toBe(false)
  })

  it('dispatch rejects an unsupported agent', () => {
    expect(() =>
      dispatch({ intent: 'x', agent: 'unsupported' as unknown as 'mock' }),
    ).toThrow(/unsupported agent/i)
  })

  it('dispatch rejects empty intent', () => {
    expect(() => dispatch({ intent: '', agent: 'mock' })).toThrow(/intent/i)
  })

  it('passes skillManifest as adapter capability without prefeeding prompt text', async () => {
    let captured: AgentAdapterStartArgs | undefined
    const skillManifest = [
      { name: 'code-reviewer', path: '/tmp/skills/code-reviewer/SKILL.md', note: 'review local diffs' },
    ]

    const { subagentId } = dispatch({
      intent: 'review the diff',
      agent: 'mock',
      skillManifest,
      _adapterOptions: {
        mock: {
          onStart: (args) => { captured = args },
        },
      },
    })
    await waitForTerminal(subagentId)

    expect(captured).toMatchObject({
      intent: 'review the diff',
      skillManifest,
    })
    expect(captured!.intent).not.toContain('cnk skill manifest')

    const started = tail({ subagentId, since: 0 }).events.find((e) => e.event.type === 'subagent_started')
    expect(started?.event).toMatchObject({ intent: 'review the diff', skillManifest })
  })
})

describe('protocol smoke — cancel', () => {
  it('cancel on an unknown but well-formed subagentId returns ok=false, alreadyTerminal=true', () => {
    const r = cancel({ subagentId: UNKNOWN_SUBAGENT_ID })
    expect(r.ok).toBe(false)
    expect(r.alreadyTerminal).toBe(true)
  })

  it('cancel after terminal returns alreadyTerminal=true (race-safe)', async () => {
    const { subagentId } = dispatch({ intent: 'fast mock', agent: 'mock', notify: makeNotifyForTest(tmpHome, '-cancel') })
    await waitForTerminal(subagentId)
    await new Promise((r) => setTimeout(r, 1000))
    const r = cancel({ subagentId })
    expect(r.ok).toBe(false)
    expect(r.alreadyTerminal).toBe(true)
  })
})

describe('mock adapter — direct cancel-mid-stream', () => {
  it('aborts the iterator and emits a terminal error event', async () => {
    const adapter = new MockAdapter({ delayMs: 30 })
    const ac = new AbortController()
    const events: AgentEvent[] = []

    const consumer = (async () => {
      for await (const evt of adapter.start({
        intent: 'cancel test',
        cwd: '/tmp',
        signal: ac.signal,
      })) {
        events.push(evt)
        if (events.length === 3) ac.abort()
      }
    })()

    await consumer

    expect(events.length).toBeLessThan(7)
    expect(events.at(-1)!.type).toBe('error')
  })
})
