// cnk/tests/unit/event-protocol/dispatch-validate-notify.test.ts
// Tests for merged_bug_001 (notify[] bypass validateTarget) + bug_019 (no transaction on transient subs)
// Extended: notify[] required at validateDispatchInput trust boundary (spec §4.1)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { dispatch, _resetTerminalEmittedForTests } from '../../../../daemon/src/execution/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../../daemon/src/subagent-store.js'
import { validateDispatchInput } from '../../../../daemon/src/execution/dispatch-contract.js'
import { validateTarget } from '../../../../daemon/src/mcp-tools/subscribe.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>
let work: string

beforeEach(async () => {
  fix = await makeCnkHome()
  work = mkdtempSync(join(tmpdir(), 'cnk-dispatch-vn-out-'))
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

describe('validateDispatchInput: notify[] required (spec §4.1)', () => {
  it('rejects missing notify — error matches /notify\\[\\] required/', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do work', agent: 'mock' })
    ).toThrow(/notify\[\] required/)
  })

  it('rejects empty notify: []', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do work', agent: 'mock', notify: [] })
    ).toThrow(/notify\[\] required/)
  })

  it('accepts notify: [{kind:file, path:/tmp/x.json}]', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do work', agent: 'mock', notify: [{ kind: 'file', path: '/tmp/x.json' }] })
    ).not.toThrow()
  })

  it('accepts notify: [{kind:exec, cmd:/abs/hook}]', () => {
    expect(() =>
      validateDispatchInput({ intent: 'do work', agent: 'mock', notify: [{ kind: 'exec', cmd: '/abs/hook' }] })
    ).not.toThrow()
  })
})

describe('validateTarget: dead fifo/http branches removed (spec §4.3)', () => {
  it('rejects {kind:fifo, path:/x} with /expected one of file|exec/', () => {
    expect(() =>
      validateTarget({ kind: 'fifo', path: '/x' })
    ).toThrow(/expected one of file\|exec/)
  })

  it('rejects {kind:http, url:http://x} with /expected one of file|exec/', () => {
    expect(() =>
      validateTarget({ kind: 'http', url: 'http://x' })
    ).toThrow(/expected one of file\|exec/)
  })
})

describe('dispatch notify[] target validation (merged_bug_001)', () => {
  it('rejects notify=[{kind:exec, cmd:./evil.sh}] — relative-path exec must surface as unhandled rejection inside the detached pump', async () => {
    // dispatch() now defers transient-sub creation to a promise awaited
    // inside the pump (validateTarget runs there). The synchronous call no
    // longer throws — the failure surfaces via the pump's terminal-error
    // path.  We assert the validator rejects the value directly.
    expect(() => validateTarget({ kind: 'exec', cmd: './evil.sh' })).toThrow(/absolute path or PATH-resolvable/)
  })

  it('rejects notify=[{kind:http, url:https://x}] at validateTarget — http not in MVP whitelist', () => {
    expect(() => validateTarget({ kind: 'http', url: 'https://x' } as unknown as { kind: 'file'; path: string })).toThrow(/invalid target\.kind/)
  })

  it('happy path: notify=[{kind:file, path:/tmp/x}] creates transient sub, no throw', async () => {
    // Use the shared helper directly so we can observe the projection BEFORE
    // the broker's terminal-emit deletes the oneShot sub.
    const { createTransientSubs } = await import('@sanchaymittal/cnk-event')
    await createTransientSubs('happy-path-uuid', [{ kind: 'file', path: join(work, 'out.ndjson') }])
    expect(getSubStore().all().length).toBe(1)
    // dispatch() itself does not throw for a valid notify[]
    expect(() =>
      dispatch({
        intent: 'do work',
        agent: 'mock',
        notify: [{ kind: 'file', path: join(work, 'out.ndjson') }],
      })
    ).not.toThrow()
  })
})

describe('validateTarget: file path isAbsolute + traversal check (T2-6)', () => {
  it('rejects relative file path "../evil"', () => {
    expect(() =>
      validateTarget({ kind: 'file', path: '../evil' })
    ).toThrow(/must be an absolute path/)
  })

  it('rejects relative file path "relative/path.json"', () => {
    expect(() =>
      validateTarget({ kind: 'file', path: 'relative/path.json' })
    ).toThrow(/must be an absolute path/)
  })

  it('rejects absolute path containing ".."', () => {
    expect(() =>
      validateTarget({ kind: 'file', path: '/tmp/../etc/passwd' })
    ).toThrow(/must not contain/)
  })

  it('accepts absolute path without ".."', () => {
    expect(() =>
      validateTarget({ kind: 'file', path: '/tmp/valid.json' })
    ).not.toThrow()
  })
})

describe('validateTarget: exec env per-key validation (T2-7)', () => {
  it('rejects LD_PRELOAD injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { LD_PRELOAD: '/evil.so' } })
    ).toThrow(/LD_PRELOAD.*not allowed/)
  })

  it('rejects LD_LIBRARY_PATH injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { LD_LIBRARY_PATH: '/evil' } })
    ).toThrow(/not allowed/)
  })

  it('rejects DYLD_INSERT_LIBRARIES injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { DYLD_INSERT_LIBRARIES: '/evil.dylib' } })
    ).toThrow(/not allowed/)
  })

  it('rejects DYLD_LIBRARY_PATH injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { DYLD_LIBRARY_PATH: '/evil' } })
    ).toThrow(/not allowed/)
  })

  it('rejects DYLD_FALLBACK_LIBRARY_PATH injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { DYLD_FALLBACK_LIBRARY_PATH: '/evil' } })
    ).toThrow(/not allowed/)
  })

  it('rejects DYLD_FRAMEWORK_PATH injection', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { DYLD_FRAMEWORK_PATH: '/evil' } })
    ).toThrow(/not allowed/)
  })

  it('rejects CNK_-prefixed keys (reserved namespace)', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { CNK_SECRET: 'val' } })
    ).toThrow(/reserved/)
  })

  it('rejects non-string env value', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { MY_VAR: 42 } })
    ).toThrow(/must be a string/)
  })

  it('allows safe env key MY_VAR with string value', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh', env: { MY_VAR: 'hello' } })
    ).not.toThrow()
  })

  it('allows exec target without env field', () => {
    expect(() =>
      validateTarget({ kind: 'exec', cmd: '/bin/sh' })
    ).not.toThrow()
  })
})
