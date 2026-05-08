import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { recordSubagent } from '../src/daemon/pid-store.js'
import { reAttachSubagents } from '../src/daemon/re-attach.js'

const home = path.join(tmpdir(), `cnk-reattach-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('re-attach', () => {
  it('keeps live subagents and seals dead ones', async () => {
    recordSubagent({ subagentId: 'alive', pid: process.pid, adapter: 'mock', startedAt: 0 })
    recordSubagent({ subagentId: 'dead', pid: 1, adapter: 'mock', startedAt: 0 })
    const sealed: string[] = []
    const result = await reAttachSubagents({
      isAlive: (p) => p === process.pid,
      sealCrashed: async (id) => { sealed.push(id) },
    })
    expect(result.alive).toEqual(['alive'])
    expect(sealed).toEqual(['dead'])
  })
})
