import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { bootStores, closeStores, getSubStore } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'
import { emit } from '../../../src/event-protocol/broker.js'
import { verifyEnvelope } from '../../../src/event-protocol/hmac.js'
import { makeCnkHome } from '../../helpers/jsonl-fixture.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>
let work: string

beforeEach(async () => {
  fix = await makeCnkHome()
  work = await mkdtemp(join(tmpdir(), 'cnk-broker-out-'))
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  await fix.cleanup()
  await rm(work, { recursive: true, force: true })
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('broker.emit', () => {
  it('writes JSONL durably AND fans out to matching file subs', async () => {
    const path = join(work, 'a.ndjson')
    await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(fix.home, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    const jsonl = readFileSync(jsonlPath, 'utf8').trim().split('\n')
    expect(jsonl.length).toBe(1)
    const out = readFileSync(path, 'utf8').trim().split('\n')
    expect(out.length).toBe(1)
    expect(JSON.parse(out[0]!).id).toBe('id-1')
  })

  it('non-matching sub does not get the event', async () => {
    const matching = join(work, 'm.ndjson')
    const other = join(work, 'o.ndjson')
    await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: matching } })
    await subscribe({ filter: "subject = '11111111-1111-4111-8111-111111111111'", target: { kind: 'file', path: other } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(matching, 'utf8').length).toBeGreaterThan(0)
    expect(() => readFileSync(other, 'utf8')).toThrow()
  })

  it('writes JSONL even with zero matching subs', async () => {
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(fix.home, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    expect(readFileSync(jsonlPath, 'utf8').length).toBeGreaterThan(0)
  })

  it('failed driver bumps failure_count; 3 failures → quarantine', async () => {
    const badPath = join(work, 'no-dir-here', 'x.ndjson')
    const out = await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: badPath } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 3))
    const sub = getSubStore().get(out.subId)!
    expect(sub.status).toBe('quarantined')
  })

  it('one slow/failing sub does not block fast ones', async () => {
    const fast = join(work, 'fast.ndjson')
    const bad = join(work, 'no-dir', 'x.ndjson')
    await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: fast } })
    await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: bad } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(fast, 'utf8').length).toBeGreaterThan(0)
  })

  it('oneShot sub is removed after first matching delivery', async () => {
    const path = join(work, 'one.ndjson')
    const out = await subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path }, oneShot: true })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    // SubStore.delete is fire-and-forget inside the broker; give the
    // pending fsync a microtask to settle before observing the projection.
    await new Promise<void>((r) => setImmediate(r))
    expect(getSubStore().get(out.subId)).toBeUndefined()
  })

  it('oneShot durable delete failure does NOT cause double-delivery', async () => {
    // P1 from PR #425 code review: pre-fix, _oneShotClaimed cleared in
    // .finally() regardless of delete success. If SubStore.delete throws
    // (ENOSPC/EIO), the projection still contains the sub but the gate
    // clears → next matching emit() delivers AGAIN. Fix: clear gate only
    // on success; leave it held on failure so racing emits skip the sub.
    const path = join(work, 'oneShot-fail.ndjson')
    const out = await subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'file', path },
      oneShot: true,
    })

    // Stub SubStore.delete to throw — simulates ENOSPC during durable delete.
    const store = getSubStore()
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const deleteSpy = vi.spyOn(store, 'delete').mockRejectedValue(new Error('simulated ENOSPC'))

    try {
      // First emit — delivery succeeds, delete fails, gate STAYS held.
      await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
      await new Promise<void>((r) => setImmediate(r))
      await new Promise<void>((r) => setImmediate(r))

      // Sub is still in projection (delete failed).
      expect(store.get(out.subId)).toBeDefined()
      // Delete was attempted.
      expect(deleteSpy).toHaveBeenCalledWith(out.subId)
      // Error logged.
      expect(consoleSpy).toHaveBeenCalled()

      // First emit wrote one line.
      const lines1 = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
      expect(lines1.length).toBe(1)

      // Second emit — gate is HELD → sub should be skipped → no second write.
      await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
      await new Promise<void>((r) => setImmediate(r))

      const lines2 = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
      expect(lines2.length).toBe(1) // No double-delivery.
    } finally {
      deleteSpy.mockRestore()
      consoleSpy.mockRestore()
    }
  })
})

describe('broker — exec + signed', () => {
  it('emits to a kind=exec sub via execDriver', async () => {
    const out = join(work, 'exec-recv.json')
    const cmd = join(work, 'echo.sh')
    writeFileSync(cmd, `#!/usr/bin/env bash\ncat > "${out}"\n`, 'utf8')
    chmodSync(cmd, 0o755)
    await subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'exec', cmd },
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(out, 'utf8').length).toBeGreaterThan(0)
  })

  it('signed sub receives a signed envelope verifiable with its key', async () => {
    const fileOut = join(work, 'signed-out.ndjson')
    const r = await subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'file', path: fileOut },
      signed: true,
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const line = readFileSync(fileOut, 'utf8').trim()
    const parsed = JSON.parse(line)
    expect(parsed.signature).toMatch(/^sha256=/)
    expect(parsed.event.id).toBe('id-1')
    const key = Buffer.from(r.signingKey, 'base64')
    const v = verifyEnvelope([key], parsed.signature, parsed.nonce, parsed.timestamp, parsed.event)
    expect(v.ok).toBe(true)
  })
})
