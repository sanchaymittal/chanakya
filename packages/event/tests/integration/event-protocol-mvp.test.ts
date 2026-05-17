import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootStores, closeStores, _resetStoresForTests } from '@sanchaymittal/cnk-event'
import { dispatch, _resetTerminalEmittedForTests } from '../../../daemon/src/execution/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../daemon/src/subagent-store.js'

let cnkHome: string
let work: string
let inbox: string

beforeEach(async () => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-mvp-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-mvp-out-'))
  inbox = mkdtempSync(join(tmpdir(), 'cnk-mvp-inbox-'))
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
  rmSync(inbox, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function makeShim(name: string, body: string): string {
  const path = join(work, name)
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, 'utf8')
  chmodSync(path, 0o755)
  return path
}

describe('Event Protocol MVP gate (spec §10.2)', () => {
  it('dispatch with notify[file, exec] — both fire and JSONL has terminal event', async () => {
    const filePath = join(work, 'a.ndjson')
    // TEST_INBOX_DIR (not CNK_*) — CNK_ prefix is blocked from caller-supplied
    // exec env per T2-7. CNK_SEQUENCE below is injected by exec.ts at spawn.
    const execShim = makeShim('cc-notify-mvp.sh', `mkdir -p "$TEST_INBOX_DIR/orphans"; cat > "$TEST_INBOX_DIR/orphans/$CNK_SEQUENCE.json"`)
    const out = dispatch({
      intent: 'mvp gate',
      agent: 'mock',
      notify: [
        { kind: 'file', path: filePath },
        { kind: 'exec', cmd: execShim, env: { TEST_INBOX_DIR: inbox } },
      ],
      parentContext: { harness: 'claude-code', sessionId: 'sess-mvp', callId: 'tool-mvp' },
    })
    const orphansDir = join(inbox, 'orphans')
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const fileReady = existsSync(filePath) && statSync(filePath).size > 0
      const execReady = existsSync(orphansDir)
        && readdirSync(orphansDir).some(f => statSync(join(orphansDir, f)).size > 0)
      if (fileReady && execReady) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }

    const fileText = readFileSync(filePath, 'utf8').trim()
    const fileEnv = JSON.parse(fileText)
    expect(fileEnv.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(fileEnv.subject).toBe(out.subagentId)
    expect(fileEnv.data.terminal).toBe('done')

    const orphans = readdirSync(orphansDir)
    expect(orphans.length).toBe(1)
    const execText = readFileSync(join(orphansDir, orphans[0]!), 'utf8').trim()
    const execEnv = JSON.parse(execText)
    expect(execEnv.subject).toBe(out.subagentId)
    expect(execEnv.data.terminal).toBe('done')

    const jsonl = readFileSync(join(cnkHome, 'events', `${out.subagentId}.jsonl`), 'utf8').trim().split('\n')
    expect(jsonl.length).toBe(1)
    expect(JSON.parse(jsonl[0]!).type).toBe('dev.cnk.subagent.terminal.v1')
  })
})
