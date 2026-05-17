// cnk/tests/unit/event-protocol/dispatch-notify.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { dispatch, _resetTerminalEmittedForTests } from '../../../../daemon/src/execution/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../../daemon/src/subagent-store.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>
let work: string

beforeEach(async () => {
  fix = await makeCnkHome()
  work = mkdtempSync(join(tmpdir(), 'cnk-disp-out-'))
  await bootStores()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(async () => {
  await closeStores()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  await fix.cleanup()
  rmSync(work, { recursive: true, force: true })
})

describe('dispatch with notify[]', () => {
  async function waitForFile(path: string, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (existsSync(path) && statSync(path).size > 0) return
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error(`notify file did not appear within ${timeoutMs}ms: ${path}`)
  }

  it('creates one transient sub per notify[] entry, oneShot:true, filtered to subagentId+terminal', async () => {
    // To observe the transient subs in the projection BEFORE the pump's
    // terminal emit deletes them, we create the subs directly via the
    // helper so this test focuses on transient-sub shape (not pump timing).
    const { createTransientSubs } = await import('@sanchaymittal/cnk-event')
    const subagentId = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'
    await createTransientSubs(subagentId, [
      { kind: 'file', path: join(work, 'a.ndjson') },
      { kind: 'file', path: join(work, 'b.ndjson') },
    ])
    const all = getSubStore().all()
    expect(all.length).toBe(2)
    expect(all[0]!.one_shot).toBe(true)
    expect(all[0]!.filter).toContain(subagentId)
    expect(all[0]!.filter).toContain('dev.cnk.subagent.terminal.v1')
  })

  it('terminal event reaches notify[] subs as CE envelopes; legacy JSONL still written', async () => {
    const out = dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
      parentContext: { harness: 'claude-code', sessionId: 's1' },
    })
    await waitForFile(join(work, 'a.ndjson'))
    const aOut = readFileSync(join(work, 'a.ndjson'), 'utf8').trim().split('\n')
    expect(aOut.length).toBe(1)
    const env = JSON.parse(aOut[0]!)
    expect(env.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(env.subject).toBe(out.subagentId)
    expect(env.data.parentContext.harness).toBe('claude-code')
    expect(existsSync(join(fix.home, 'subagents', `${out.subagentId}.jsonl`))).toBe(true)
  })

  it('oneShot sub is removed from store after terminal fires', async () => {
    dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
    })
    await waitForFile(join(work, 'a.ndjson'))
    // After delivery, broker fires-and-forgets subStore.delete; an extra tick
    // lets that durable append settle so the projection no longer sees the row.
    await new Promise<void>((r) => setTimeout(r, 250))
    expect(getSubStore().all().length).toBe(0)
  })

  it('omitting notify[] does not create transient subs', async () => {
    dispatch({ intent: 'do nothing', agent: 'mock' })
    await new Promise<void>((r) => setImmediate(r))
    expect(getSubStore().all().length).toBe(0)
  })
})
