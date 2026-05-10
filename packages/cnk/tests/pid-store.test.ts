import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { recordSubagent, listLiveSubagents, removeSubagent } from '../src/daemon/pid-store.js'
import { closeDb } from '../src/event-protocol/sqlite.js'

let home: string
let prev: string | undefined
beforeEach(() => {
  prev = process.env.CNK_HOME
  home = path.join(tmpdir(), `cnk-pid-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  process.env.CNK_HOME = home
  fs.mkdirSync(home, { recursive: true })
})
afterEach(() => {
  closeDb()
  fs.rmSync(home, { recursive: true, force: true })
  if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
})

describe('pid-store', () => {
  it('records and lists', () => {
    recordSubagent({ subagentId: 'A', pid: 99999, adapter: 'mock', startedAt: Date.now() })
    const live = listLiveSubagents((p) => p === 99999)
    expect(live).toHaveLength(1)
    expect(live[0].subagentId).toBe('A')
  })

  it('removeSubagent deletes by id', () => {
    recordSubagent({ subagentId: 'A', pid: 1, adapter: 'mock', startedAt: 0 })
    removeSubagent('A')
    expect(listLiveSubagents(() => true)).toHaveLength(0)
  })
})
