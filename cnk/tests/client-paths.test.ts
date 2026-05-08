import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { stateDir, sockPath, lockPath, jsonPath, logPath, dbPath, jsonlDir } from '../src/client/paths.js'
import path from 'node:path'

describe('paths', () => {
  let prev: string | undefined
  beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = '/tmp/cnk-test-home' })
  afterEach(() => { if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

  it('returns CNK_HOME-rooted paths', () => {
    expect(stateDir()).toBe('/tmp/cnk-test-home')
    expect(sockPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.sock'))
    expect(lockPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.lock'))
    expect(jsonPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.json'))
    expect(logPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.log'))
    expect(dbPath()).toBe(path.join('/tmp/cnk-test-home', 'cnk.db'))
    expect(jsonlDir()).toBe(path.join('/tmp/cnk-test-home', 'subagents'))
  })
})
