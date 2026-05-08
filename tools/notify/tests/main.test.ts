import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleEnvelope } from '../src/main.js'

let inbox: string

beforeEach(() => { inbox = mkdtempSync(join(tmpdir(), 'cnk-notify-')) })
afterEach(() => { rmSync(inbox, { recursive: true, force: true }) })

const baseEnv = {
  specversion: '1.0', id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
  time: '2026-05-08T00:00:00Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
  sequence: '1',
  data: {
    terminal: 'done', summary: 'ok', tokenUsage: {}, wallMs: 0,
    parentContext: { harness: 'claude-code', sessionId: 'sess1', callId: 'call1' },
  },
}

describe('cnk-notify shim', () => {
  it('writes envelope to <inbox>/<sessionId>/<callId>.json', () => {
    handleEnvelope(baseEnv, { CNK_INBOX: inbox })
    const written = readFileSync(join(inbox, 'sess1', 'call1.json'), 'utf8')
    expect(JSON.parse(written).id).toBe('id1')
  })

  it('falls back to <inbox>/orphans/<id>.json when sessionId / callId absent', () => {
    const env = { ...baseEnv, data: { terminal: 'done' } }
    handleEnvelope(env, { CNK_INBOX: inbox })
    const written = readFileSync(join(inbox, 'orphans', 'id1.json'), 'utf8')
    expect(JSON.parse(written).id).toBe('id1')
  })

  it('exits non-zero (throws) when CNK_INBOX is missing', () => {
    expect(() => handleEnvelope(baseEnv, {})).toThrow(/CNK_INBOX/)
  })

  it('path-traversal in sessionId/callId is rejected — file stays under inbox/orphans, not outside', () => {
    const traversalEnv = {
      ...baseEnv,
      id: 'safe-id',
      data: {
        ...baseEnv.data,
        parentContext: { harness: 'claude-code', sessionId: '../../etc', callId: 'passwd' },
      },
    }
    handleEnvelope(traversalEnv, { CNK_INBOX: inbox })
    // Must NOT write outside inbox
    expect(existsSync('/etc/passwd.json')).toBe(false)
    // Must write to orphans subdir inside inbox
    const orphanPath = join(inbox, 'orphans', 'safe-id.json')
    expect(existsSync(orphanPath)).toBe(true)
    const written = JSON.parse(readFileSync(orphanPath, 'utf8'))
    expect(written.id).toBe('safe-id')
  })
})
