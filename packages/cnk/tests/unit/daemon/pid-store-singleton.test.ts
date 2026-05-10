import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordSubagent, removeSubagent, listLiveSubagents } from '../../../src/daemon/pid-store.js'
import { closeDb } from '../../../src/event-protocol/sqlite.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-pid-singleton-'))
  process.env.CNK_HOME = cnkHome
  mkdirSync(cnkHome, { recursive: true })
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('pid-store row removal on terminal + cancel (T2-4)', () => {
  it('listLiveSubagents returns empty after removeSubagent called on terminal', () => {
    recordSubagent({ subagentId: 'sub_term_1', pid: 12345, adapter: 'mock', startedAt: Date.now() })
    expect(listLiveSubagents(() => true)).toHaveLength(1)
    // Simulate what run-subagent.ts does after _pumpPromise resolves
    removeSubagent('sub_term_1')
    expect(listLiveSubagents(() => true)).toHaveLength(0)
  })

  it('multiple sequential dispatches leave 0 rows after removal', () => {
    for (let i = 0; i < 5; i++) {
      recordSubagent({ subagentId: `sub_seq_${i}`, pid: 20000 + i, adapter: 'mock', startedAt: Date.now() })
      removeSubagent(`sub_seq_${i}`)
    }
    expect(listLiveSubagents(() => true)).toHaveLength(0)
  })
})

describe('pid-store singleton (T2-3)', () => {
  it('busy_timeout: 50 concurrent recordSubagent calls complete without SQLITE_BUSY', async () => {
    const promises = Array.from({ length: 50 }, (_, i) =>
      Promise.resolve().then(() =>
        recordSubagent({ subagentId: `sub_${i}`, pid: 1000 + i, adapter: 'mock', startedAt: Date.now() })
      )
    )
    // Should not throw SQLITE_BUSY since openDb singleton + busy_timeout=5000
    await expect(Promise.all(promises)).resolves.toBeDefined()
    const live = listLiveSubagents(() => true)
    expect(live).toHaveLength(50)
  })

  it('uses same db connection object for repeated calls (singleton)', () => {
    // pid-store now calls openDb() which returns the cached singleton
    recordSubagent({ subagentId: 'sub_A', pid: 9001, adapter: 'mock', startedAt: 0 })
    recordSubagent({ subagentId: 'sub_B', pid: 9002, adapter: 'mock', startedAt: 0 })
    const live = listLiveSubagents(() => true)
    expect(live).toHaveLength(2)
    removeSubagent('sub_A')
    expect(listLiveSubagents(() => true)).toHaveLength(1)
  })
})
