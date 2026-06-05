import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { appendCEEvent, eventsPath } from '@sanchaymittal/cnk-event'
import type { CEEnvelope } from '@sanchaymittal/cnk-event'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-jsonl-events-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/daemon/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('jsonl-events', () => {
  it('appends one CE envelope per line', () => {
    appendCEEvent(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    appendCEEvent(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
    const text = readFileSync(eventsPath('cf8187cc-bc4f-4b71-90b0-2bd922959b88'), 'utf8')
    const lines = text.split('\n').filter(l => l.length > 0)
    expect(lines.length).toBe(2)
    const parsed1 = JSON.parse(lines[0]!) as CEEnvelope
    expect(parsed1.sequence).toBe('1')
  })

  it('creates events dir and CE log with private modes', () => {
    appendCEEvent(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(statSync(join(cnkHome, 'events')).mode & 0o777).toBe(0o700)
    expect(statSync(eventsPath('cf8187cc-bc4f-4b71-90b0-2bd922959b88')).mode & 0o777).toBe(0o600)
  })

  it('eventsPath rejects non-UUID subject', () => {
    expect(() => eventsPath('not-a-uuid')).toThrow()
  })

  it('default home falls back to ~/.cnk when CNK_HOME unset', () => {
    delete process.env.CNK_HOME
    const p = eventsPath('cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(p.startsWith(join(homedir(), '.cnk', 'events'))).toBe(true)
  })
})
