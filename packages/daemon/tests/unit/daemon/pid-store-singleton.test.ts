import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PidStore } from '../../../src/storage/pid-store-jsonl.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-pid-singleton-'))
  process.env.CNK_HOME = cnkHome
  mkdirSync(cnkHome, { recursive: true })
})

afterEach(async () => {
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('pid-store row removal on terminal + cancel (T2-4)', () => {
  it('list returns empty after remove called on terminal', async () => {
    const p = new PidStore()
    await p.boot()
    await p.record('11111111-1111-4111-8111-111111111101', 12345, 'mock')
    expect(p.list()).toHaveLength(1)
    // Simulate what run-subagent.ts does after _pumpPromise resolves
    await p.remove('11111111-1111-4111-8111-111111111101')
    expect(p.list()).toHaveLength(0)
    await p.close()
  })

  it('multiple sequential dispatches leave 0 rows after removal', async () => {
    const p = new PidStore()
    await p.boot()
    const ids = Array.from({ length: 5 }, (_, i) => `11111111-1111-4111-8111-10000000000${i}`)
    for (let i = 0; i < ids.length; i++) {
      await p.record(ids[i]!, 20000 + i, 'mock')
      await p.remove(ids[i]!)
    }
    expect(p.list()).toHaveLength(0)
    await p.close()
  })
})

describe('pid-store concurrent writes (T2-3)', () => {
  it('50 concurrent record calls complete without error', async () => {
    const p = new PidStore()
    await p.boot()
    // Generate 50 unique UUID-shaped ids
    const ids = Array.from({ length: 50 }, (_, i) =>
      `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
    )
    const promises = ids.map((id, i) => p.record(id, 1000 + i, 'mock'))
    await expect(Promise.all(promises)).resolves.toBeDefined()
    expect(p.list()).toHaveLength(50)
    await p.close()
  })

  it('boot replay restores entries written by a prior instance', async () => {
    const p1 = new PidStore()
    await p1.boot()
    await p1.record('22222222-2222-4222-8222-222222222201', 9001, 'mock')
    await p1.record('22222222-2222-4222-8222-222222222202', 9002, 'mock')
    await p1.close()

    const p2 = new PidStore()
    await p2.boot()
    expect(p2.list()).toHaveLength(2)
    await p2.close()
  })
})
