import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, chmodSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileDriver } from '../../../src/event-protocol/drivers/file.js'
import type { CEEnvelope, SigBundle } from '../../../src/event-protocol/types.js'

let work: string

beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'cnk-file-drv-')) })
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
    sequence: '1', data: { terminal: 'done', summary: 'x' },
  }
}

describe('fileDriver', () => {
  it('appends one NDJSON line per call (unsigned)', async () => {
    const path = join(work, 'out.ndjson')
    await fileDriver({ kind: 'file', path }, env(), undefined)
    await fileDriver({ kind: 'file', path }, { ...env(), id: 'id2', sequence: '2' }, undefined)
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBe(2)
    expect(JSON.parse(lines[0]!).id).toBe('id1')
    expect(JSON.parse(lines[1]!).id).toBe('id2')
  })

  it('wraps in signature envelope when sig provided', async () => {
    const path = join(work, 'out2.ndjson')
    const sig: SigBundle = { signature: 'sha256=abc', nonce: '01HXY', timestamp: '2026-05-08T00:00:00Z' }
    await fileDriver({ kind: 'file', path }, env(), sig)
    const line = readFileSync(path, 'utf8').trim()
    const parsed = JSON.parse(line)
    expect(parsed.signature).toBe('sha256=abc')
    expect(parsed.nonce).toBe('01HXY')
    expect(parsed.event.id).toBe('id1')
  })

  it('throws on unwritable path', async () => {
    const path = join(work, 'no-such-dir', 'file.ndjson')
    await expect(fileDriver({ kind: 'file', path }, env(), undefined)).rejects.toThrow()
  })

  it('throws on permission-denied path', async () => {
    const denied = join(work, 'denied')
    writeFileSync(denied, '')
    chmodSync(denied, 0o400)
    try {
      await expect(fileDriver({ kind: 'file', path: denied }, env(), undefined)).rejects.toThrow()
    } finally {
      chmodSync(denied, 0o600)
    }
  })
})
