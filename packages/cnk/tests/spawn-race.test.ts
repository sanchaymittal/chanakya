import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '../src/runtime/daemon.js'

const home = path.join(tmpdir(), `cnk-spawn-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('spawn race', () => {
  it('serializes concurrent ensureDaemonRunning calls under flock', async () => {
    let spawnCount = 0
    const stub = async () => { spawnCount++; await new Promise((r) => setTimeout(r, 50)) }
    const calls = Array.from({ length: 5 }, () => ensureDaemonRunning({ spawnFn: stub, expectedVersion: '0.0.1', isAlive: () => false, isSocketConnectable: async () => false }))
    await Promise.all(calls)
    expect(spawnCount).toBe(1)
  })
})
