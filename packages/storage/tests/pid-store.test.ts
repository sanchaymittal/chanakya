import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../daemon/tests/helpers/jsonl-fixture.js'
import { PidStore } from '../src/storage/pid-store-jsonl'

describe('PidStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let p: PidStore
  beforeEach(async () => { fix = await makeCnkHome(); p = new PidStore(); await p.boot() })
  afterEach(async () => { await p.close(); await fix.cleanup() })

  test('record + list', async () => {
    await p.record('sa1', 12345, 'claude-code')
    expect(p.list()).toEqual([expect.objectContaining({ subagent_id: 'sa1', pid: 12345, adapter: 'claude-code' })])
  })
  test('remove drops entry', async () => {
    await p.record('sa1', 12345, 'claude-code')
    await p.remove('sa1')
    expect(p.list()).toEqual([])
  })
  test('boot replay restores entries', async () => {
    await p.record('sa2', 999, 'codex'); await p.close()
    const fresh = new PidStore(); await fresh.boot()
    expect(fresh.list()).toHaveLength(1)
    await fresh.close()
  })
})
