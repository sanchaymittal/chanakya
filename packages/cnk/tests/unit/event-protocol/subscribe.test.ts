import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests } from '../../../src/event-protocol/registry.js'
import { subscribe, validateTarget } from '../../../src/mcp-tools/subscribe.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-sub-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('subscribe — MVP target kind narrowing (bug_022)', () => {
  it('rejects target.kind=http (post-MVP)', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'http', url: 'http://localhost:9090/e' } as unknown as { kind: 'file'; path: string },
      })
    ).toThrow(/invalid target\.kind/)
  })

  it('rejects target.kind=fifo (post-MVP)', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'fifo', path: '/tmp/myfifo' } as unknown as { kind: 'file'; path: string },
      })
    ).toThrow(/invalid target\.kind/)
  })

  it('accepts target.kind=file', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok.ndjson' },
      })
    ).not.toThrow()
  })

  it('accepts target.kind=exec', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'exec', cmd: 'notify-send' },
      })
    ).not.toThrow()
  })
})

describe('subscribe — expiresAt RFC3339 validation (bug_005)', () => {
  it('rejects expiresAt="tomorrow" (not RFC3339)', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok.ndjson' },
        expiresAt: 'tomorrow',
      })
    ).toThrow('expiresAt must be a valid RFC3339 timestamp')
  })

  it('accepts expiresAt="2026-01-01T00:00:00Z" (valid RFC3339)', () => {
    expect(() =>
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok2.ndjson' },
        expiresAt: '2026-01-01T00:00:00Z',
      })
    ).not.toThrow()
  })
})

describe('validateTarget — exported (dependency for bug_001)', () => {
  it('is callable from outside module', () => {
    expect(typeof validateTarget).toBe('function')
    expect(() => validateTarget({ kind: 'file', path: '/tmp/x.ndjson' })).not.toThrow()
  })

  it('throws on invalid kind', () => {
    expect(() => validateTarget({ kind: 'http', url: 'http://x' })).toThrow(/invalid target\.kind/)
  })
})
