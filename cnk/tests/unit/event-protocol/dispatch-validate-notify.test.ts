// cnk/tests/unit/event-protocol/dispatch-validate-notify.test.ts
// Tests for merged_bug_001 (notify[] bypass validateTarget) + bug_019 (no transaction on transient subs)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../../src/tools/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../src/subagent-store.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-dispatch-vn-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-dispatch-vn-out-'))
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

describe('dispatch notify[] target validation (merged_bug_001)', () => {
  it('rejects notify=[{kind:exec, cmd:./evil.sh}] — relative-path exec must not reach spawn', () => {
    expect(() =>
      dispatch({
        intent: 'do work',
        agent: 'mock',
        notify: [{ kind: 'exec', cmd: './evil.sh' }],
      })
    ).toThrow(/absolute path or PATH-resolvable/)
  })

  it('rejects notify=[{kind:http, url:https://x}] — http not in MVP whitelist', () => {
    expect(() =>
      dispatch({
        intent: 'do work',
        agent: 'mock',
        notify: [{ kind: 'http', url: 'https://x' } as unknown as { kind: 'file'; path: string }],
      })
    ).toThrow(/invalid target\.kind/)
  })

  it('happy path: notify=[{kind:file, path:/tmp/x}] creates transient sub, no throw', () => {
    expect(() =>
      dispatch({
        intent: 'do work',
        agent: 'mock',
        notify: [{ kind: 'file', path: join(work, 'out.ndjson') }],
      })
    ).not.toThrow()
    expect(getRegistry().size()).toBeGreaterThanOrEqual(1)
  })
})
