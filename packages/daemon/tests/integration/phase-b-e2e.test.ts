import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootStores, closeStores, _resetStoresForTests } from '../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../src/execution/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../src/subagent-store.js'

let cnkHome: string
let work: string

beforeEach(async () => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-phase-b-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-phase-b-out-'))
  process.env.CNK_HOME = cnkHome
  _resetStoresForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  _resetStoresForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('Phase B end-to-end (mock adapter, file transport)', () => {
  it('dispatch → mock done → 2 file subs each receive one CE terminal envelope', async () => {
    const aPath = join(work, 'a.ndjson')
    const bPath = join(work, 'b.ndjson')
    const out = dispatch({
      intent: 'mvp smoke',
      agent: 'mock',
      notify: [
        { kind: 'file', path: aPath },
        { kind: 'file', path: bPath },
      ],
      parentContext: { harness: 'claude-code', sessionId: 'sess-1', callId: 'toolu_1' },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    const a = JSON.parse(readFileSync(aPath, 'utf8').trim())
    const b = JSON.parse(readFileSync(bPath, 'utf8').trim())
    expect(a.specversion).toBe('1.0')
    expect(b.specversion).toBe('1.0')
    expect(a.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(a.subject).toBe(out.subagentId)
    expect(a.data.terminal).toBe('done')
    expect(a.data.parentContext).toMatchObject({ harness: 'claude-code', sessionId: 'sess-1', callId: 'toolu_1' })
    expect(a.data.tokenUsage).toMatchObject({ inputTokens: 100, outputTokens: 50 })
    expect(a.data.wallMs).toBeGreaterThanOrEqual(0)
    expect(a.sequence).toBe('1')
    const eventsJsonl = join(cnkHome, 'events', `${out.subagentId}.jsonl`)
    expect(existsSync(eventsJsonl)).toBe(true)
  })
})
