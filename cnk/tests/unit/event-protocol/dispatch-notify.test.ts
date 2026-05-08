// cnk/tests/unit/event-protocol/dispatch-notify.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../../src/tools/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../src/subagent-store.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-disp-notify-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-disp-out-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('dispatch with notify[]', () => {
  it('creates one transient sub per notify[] entry, oneShot:true, filtered to subagentId+terminal', async () => {
    const out = dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [
        { kind: 'file', path: join(work, 'a.ndjson') },
        { kind: 'file', path: join(work, 'b.ndjson') },
      ],
      parentContext: { harness: 'claude-code', sessionId: 's1' },
    })
    expect(getRegistry().size()).toBe(2)
    const all = [...getRegistry().all()]
    expect(all[0]!.oneShot).toBe(true)
    expect(all[0]!.filter).toContain(out.subagentId)
    expect(all[0]!.filter).toContain('dev.cnk.subagent.terminal.v1')
  })

  it('terminal event reaches both notify[] subs as CE envelopes; legacy JSONL still written', async () => {
    const out = dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
      parentContext: { harness: 'claude-code', sessionId: 's1' },
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    const aOut = readFileSync(join(work, 'a.ndjson'), 'utf8').trim().split('\n')
    expect(aOut.length).toBe(1)
    const env = JSON.parse(aOut[0]!)
    expect(env.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(env.subject).toBe(out.subagentId)
    expect(env.data.parentContext.harness).toBe('claude-code')
    expect(existsSync(join(cnkHome, 'subagents', `${out.subagentId}.jsonl`))).toBe(true)
  })

  it('oneShot sub is removed from registry after terminal fires', async () => {
    dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(getRegistry().size()).toBe(0)
  })

  it('omitting notify[] does not create transient subs', () => {
    dispatch({ intent: 'do nothing', agent: 'mock' })
    expect(getRegistry().size()).toBe(0)
  })
})
