import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '../src/runtime/daemon.js'
import { resolveCnkCliEntrypoint } from '../src/runtime/entrypoints.js'

let home: string
let prevHome: string | undefined
let prevCliPath: string | undefined

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'cnk-runtime-daemon-'))
  prevHome = process.env.CNK_HOME
  process.env.CNK_HOME = home
  prevCliPath = process.env.CNK_CLI_PATH
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.CNK_HOME
  else process.env.CNK_HOME = prevHome
  if (prevCliPath === undefined) delete process.env.CNK_CLI_PATH
  else process.env.CNK_CLI_PATH = prevCliPath
  rmSync(home, { recursive: true, force: true })
})

describe('runtime daemon helpers', () => {
  it('resolveCnkCliEntrypoint honors CNK_CLI_PATH override', () => {
    process.env.CNK_CLI_PATH = '/tmp/custom-cnk-cli.js'
    expect(resolveCnkCliEntrypoint()).toBe('/tmp/custom-cnk-cli.js')
  })

  it('resolveCnkCliEntrypoint defaults to the daemon package CLI', () => {
    delete process.env.CNK_CLI_PATH
    expect(path.normalize(resolveCnkCliEntrypoint())).toMatch(
      new RegExp(`${path.sep}packages${path.sep}daemon${path.sep}dist${path.sep}cli\\.js$`),
    )
  })

  it('ensureDaemonRunning calls the injected spawnFn when it owns the singleton lock', async () => {
    let spawned = false
    await ensureDaemonRunning({
      expectedVersion: '0.0.1',
      spawnFn: async () => { spawned = true },
      isAlive: () => false,
      isSocketConnectable: async () => false,
    })
    expect(spawned).toBe(true)
    expect(fs.existsSync(home)).toBe(true)
  })

  it('hands the singleton lock to the spawned daemon pid', async () => {
    const childPid = 43210
    await ensureDaemonRunning({
      expectedVersion: '0.0.1',
      spawnFn: (async () => childPid) as any,
      isAlive: (pid) => pid === childPid,
      isSocketConnectable: async () => true,
    })

    expect(fs.readFileSync(path.join(home, 'cnkd.lock.d', 'pid'), 'utf8')).toBe(String(childPid))
  })
})
