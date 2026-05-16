import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeCnkdJson, readCnkdJson, isVersionMatch, unlinkCnkdJson } from '../src/daemon/cnkd-json.js'
import { registryPath } from '../src/runtime/state-paths.js'

let prev: string | undefined
const home = path.join(tmpdir(), `cnk-test-${Date.now()}`)

beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('cnkd-json', () => {
  it('writes and reads a handshake record', () => {
    writeCnkdJson({ pid: 1234, version: '0.0.1', sockPath: '/tmp/x.sock' })
    expect(readCnkdJson()).toEqual({ pid: 1234, version: '0.0.1', sockPath: '/tmp/x.sock', startedAt: expect.any(Number) })
  })

  it('returns null when missing', () => { expect(readCnkdJson()).toBeNull() })

  it('isVersionMatch returns true on match', () => {
    expect(isVersionMatch({ pid: 1, version: '0.0.1', sockPath: 's', startedAt: 0 }, '0.0.1')).toBe(true)
  })

  it('isVersionMatch returns false on mismatch', () => {
    expect(isVersionMatch({ pid: 1, version: '0.0.1', sockPath: 's', startedAt: 0 }, '0.0.2')).toBe(false)
  })

  it('unlinkCnkdJson removes the registry file', () => {
    writeCnkdJson({ pid: 1, version: '0.0.1', sockPath: '/tmp/x.sock' })
    expect(fs.existsSync(registryPath())).toBe(true)
    unlinkCnkdJson()
    expect(fs.existsSync(registryPath())).toBe(false)
  })

  it('unlinkCnkdJson is a no-op when the file is missing (ENOENT silent)', () => {
    expect(() => unlinkCnkdJson()).not.toThrow()
    expect(fs.existsSync(registryPath())).toBe(false)
  })
})
