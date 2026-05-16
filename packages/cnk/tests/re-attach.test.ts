import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PidStore } from '../src/storage/pid-store-jsonl.js'
import { reAttachSubagents } from '../src/daemon/re-attach.js'
import { bootStores, closeStores } from '../src/event-protocol/registry.js'

const home = path.join(tmpdir(), `cnk-reattach-${Date.now()}`)
let prev: string | undefined
beforeEach(async () => {
  prev = process.env.CNK_HOME
  process.env.CNK_HOME = home
  fs.mkdirSync(home, { recursive: true })
  // Boot stores so reAttachSubagents can call getPidStore()
  await bootStores()
})
afterEach(async () => {
  await closeStores()
  fs.rmSync(home, { recursive: true, force: true })
  if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
})

// assertValidSubagentId requires a UUID v4; use real IDs so appendEvent
// inside re-attach can succeed.
const ALIVE_ID = '11111111-1111-4111-8111-111111111111'
const DEAD_ID = '22222222-2222-4222-8222-222222222222'
const DEAD_CLEAN_ID = '33333333-3333-4333-8333-333333333333'

describe('re-attach', () => {
  it('keeps live subagents and seals dead ones', async () => {
    // Seed via PidStore (since bootStores already booted the singleton,
    // we must use a fresh instance or the registry singleton directly)
    const pidStore = new PidStore()
    await pidStore.boot()
    await pidStore.record(ALIVE_ID, process.pid, 'mock')
    await pidStore.record(DEAD_ID, 1, 'mock')
    await pidStore.close()

    // Re-boot the registry singleton so getPidStore() sees the seeded data
    await closeStores()
    await bootStores()

    const sealed: string[] = []
    const result = await reAttachSubagents({
      isAlive: (p) => p === process.pid,
      sealCrashed: async (id) => { sealed.push(id) },
    })
    expect(result.alive).toEqual([ALIVE_ID])
    expect(sealed).toEqual([DEAD_ID])
  })

  it('does not fire sealCrashed when dead pid already wrote a terminal', async () => {
    const pidStore = new PidStore()
    await pidStore.boot()
    await pidStore.record(DEAD_CLEAN_ID, 1, 'mock')
    await pidStore.close()

    // Re-boot registry
    await closeStores()
    await bootStores()

    // Pre-write a terminal event directly to the JSONL file so re-attach
    // sees the subagent as already-sealed (no synthetic terminal needed).
    const subDir = path.join(home, 'subagents')
    fs.mkdirSync(subDir, { recursive: true })
    const jsonl = path.join(subDir, `${DEAD_CLEAN_ID}.jsonl`)
    const terminal = { event: { type: 'done', summary: 'ok' } }
    fs.writeFileSync(jsonl, JSON.stringify(terminal) + '\n')
    const sealed: string[] = []
    const result = await reAttachSubagents({
      isAlive: () => false,
      sealCrashed: async (id) => { sealed.push(id) },
    })
    expect(result.alive).toEqual([])
    expect(result.sealed).toEqual([])
    expect(sealed).toEqual([])
  })
})
