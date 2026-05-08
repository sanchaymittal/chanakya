import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execDriver } from '../../../src/event-protocol/drivers/exec.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let work: string

beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'cnk-exec-drv-')) })
afterEach(() => { rmSync(work, { recursive: true, force: true }) })

function env(): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: 'cnk://localhost/runtime/cnk/subagent/abc',
    type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: '1', data: { terminal: 'done', summary: 'hello' },
  }
}

function makeShim(name: string, body: string): string {
  const path = join(work, name)
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, 'utf8')
  chmodSync(path, 0o755)
  return path
}

describe('execDriver', () => {
  it('writes envelope to child stdin; child sees CNK_* env vars', async () => {
    const out = join(work, 'received.json')
    const cmd = makeShim('echo.sh', `cat > "${out}"; echo "$CNK_SUBAGENT_ID|$CNK_PROTOCOL_VERSION|$CNK_EVENT_TYPE|$CNK_SEQUENCE" >> "${out}.env"`)
    await execDriver({ kind: 'exec', cmd }, env(), undefined)
    const stdin = readFileSync(out, 'utf8')
    expect(JSON.parse(stdin).id).toBe('id1')
    const envline = readFileSync(`${out}.env`, 'utf8').trim()
    expect(envline).toBe('abc|1|dev.cnk.subagent.terminal.v1|1')
  })

  it('signed-mode adds CNK_SIGNATURE / CNK_NONCE / CNK_TIMESTAMP', async () => {
    const out = join(work, 'sig.env')
    const cmd = makeShim('sig.sh', `echo "$CNK_SIGNATURE|$CNK_NONCE|$CNK_TIMESTAMP" > "${out}"; cat > /dev/null`)
    await execDriver({ kind: 'exec', cmd }, env(), { signature: 'sha256=abc', nonce: '01HXY', timestamp: '2026-05-08T00:00:00Z' })
    const text = readFileSync(out, 'utf8').trim()
    expect(text).toBe('sha256=abc|01HXY|2026-05-08T00:00:00Z')
  })

  it('throws on non-zero exit and surfaces stderr', async () => {
    const cmd = makeShim('fail.sh', 'echo "boom" >&2; cat > /dev/null; exit 7')
    await expect(execDriver({ kind: 'exec', cmd }, env(), undefined)).rejects.toThrow(/boom|exit/i)
  })

  it('times out and SIGKILLs hung child', async () => {
    const cmd = makeShim('hang.sh', 'sleep 30')
    await expect(execDriver({ kind: 'exec', cmd, args: [] }, env(), undefined)).rejects.toThrow(/timeout|killed/i)
  }, 10_000)

  it('does not invoke a shell — args do not expand', async () => {
    const out = join(work, 'arg.txt')
    const cmd = makeShim('arg.sh', `echo "$1" > "${out}"; cat > /dev/null`)
    await execDriver({ kind: 'exec', cmd, args: ['$(date)'] }, env(), undefined)
    expect(readFileSync(out, 'utf8').trim()).toBe('$(date)')
  })
})
