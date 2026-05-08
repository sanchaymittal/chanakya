import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'
import { emit } from '../../../src/event-protocol/broker.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-broker-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-broker-out-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('broker.emit', () => {
  it('writes JSONL durably AND fans out to matching file subs', async () => {
    const path = join(work, 'a.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(cnkHome, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    const jsonl = readFileSync(jsonlPath, 'utf8').trim().split('\n')
    expect(jsonl.length).toBe(1)
    const out = readFileSync(path, 'utf8').trim().split('\n')
    expect(out.length).toBe(1)
    expect(JSON.parse(out[0]!).id).toBe('id-1')
  })

  it('non-matching sub does not get the event', async () => {
    const matching = join(work, 'm.ndjson')
    const other = join(work, 'o.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: matching } })
    subscribe({ filter: "subject = '11111111-1111-4111-8111-111111111111'", target: { kind: 'file', path: other } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(matching, 'utf8').length).toBeGreaterThan(0)
    expect(() => readFileSync(other, 'utf8')).toThrow()
  })

  it('writes JSONL even with zero matching subs', async () => {
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(cnkHome, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    expect(readFileSync(jsonlPath, 'utf8').length).toBeGreaterThan(0)
  })

  it('failed driver bumps failureCount; 3 failures → quarantine', async () => {
    const badPath = join(work, 'no-dir-here', 'x.ndjson')
    const out = subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: badPath } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 3))
    const sub = getRegistry().get(out.subId)!
    expect(sub.status).toBe('quarantined')
  })

  it('one slow/failing sub does not block fast ones', async () => {
    const fast = join(work, 'fast.ndjson')
    const bad = join(work, 'no-dir', 'x.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: fast } })
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: bad } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(fast, 'utf8').length).toBeGreaterThan(0)
  })

  it('oneShot sub is removed after first matching delivery', async () => {
    const path = join(work, 'one.ndjson')
    const out = subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path }, oneShot: true })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(getRegistry().get(out.subId)).toBeUndefined()
  })
})

import { writeFileSync, chmodSync } from 'node:fs'
import { verifyEnvelope } from '../../../src/event-protocol/hmac.js'

describe('broker — exec + signed', () => {
  it('emits to a kind=exec sub via execDriver', async () => {
    const out = join(work, 'exec-recv.json')
    const cmd = join(work, 'echo.sh')
    writeFileSync(cmd, `#!/usr/bin/env bash\ncat > "${out}"\n`, 'utf8')
    chmodSync(cmd, 0o755)
    subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'exec', cmd },
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(out, 'utf8').length).toBeGreaterThan(0)
  })

  it('signed sub receives a signed envelope verifiable with its key', async () => {
    const fileOut = join(work, 'signed-out.ndjson')
    const r = subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'file', path: fileOut },
      signed: true,
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const line = readFileSync(fileOut, 'utf8').trim()
    const parsed = JSON.parse(line)
    expect(parsed.signature).toMatch(/^sha256=/)
    expect(parsed.event.id).toBe('id-1')
    const key = Buffer.from(r.signingKey, 'base64')
    const v = verifyEnvelope([key], parsed.signature, parsed.nonce, parsed.timestamp, parsed.event)
    expect(v.ok).toBe(true)
  })
})
