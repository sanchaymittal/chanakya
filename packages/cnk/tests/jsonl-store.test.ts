// packages/cnk/tests/jsonl-store.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AppendLog, Snapshot } from '../src/event-protocol/jsonl-store'

describe('AppendLog', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-jsonl-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('appendNoSync writes one JSON line per call', async () => {
    const log = new AppendLog(join(dir, 't.jsonl'))
    await log.appendNoSync({ v: 1, op: 'a' })
    await log.appendNoSync({ v: 1, op: 'b' })
    await log.syncIfDirty()
    const lines = (await readFile(join(dir, 't.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0])).toEqual({ v: 1, op: 'a' })
  })

  test('100 parallel appends produce 100 lines, no interleaving', async () => {
    const log = new AppendLog(join(dir, 'parallel.jsonl'))
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => log.appendNoSync({ v: 1, op: 'set', i }))
    )
    await log.syncIfDirty()
    const lines = (await readFile(join(dir, 'parallel.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(100)
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow()
  })

  test('appendAndSync forces fdatasync before resolve', async () => {
    const log = new AppendLog(join(dir, 's.jsonl'))
    await log.appendAndSync({ v: 1, op: 'durable' })
    // file exists with content, no need to call syncIfDirty
    const s = await stat(join(dir, 's.jsonl'))
    expect(s.size).toBeGreaterThan(0)
  })

  test('appendBatchAndSync writes all in single I/O + one fsync', async () => {
    const log = new AppendLog(join(dir, 'batch.jsonl'))
    const records = Array.from({ length: 50 }, (_, i) => ({ v: 1, op: 'del', i }))
    await log.appendBatchAndSync(records)
    const lines = (await readFile(join(dir, 'batch.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(50)
  })

  test('dirty-queue cap (10000) blocks further appends until drain', async () => {
    const log = new AppendLog(join(dir, 'cap.jsonl'), { maxDirty: 10 })
    for (let i = 0; i < 10; i++) await log.appendNoSync({ v: 1, op: 'x', i })
    const blocked = log.appendNoSync({ v: 1, op: 'overflow' })
    // not yet resolved
    const racer = Promise.race([blocked, new Promise(r => setTimeout(() => r('timeout'), 50))])
    expect(await racer).toBe('timeout')
    await log.syncIfDirty()
    await blocked
  })

  test('creates file with mode 0o600', async () => {
    const log = new AppendLog(join(dir, 'm.jsonl'))
    await log.appendAndSync({ v: 1 })
    const s = await stat(join(dir, 'm.jsonl'))
    expect(s.mode & 0o777).toBe(0o600)
  })

  describe('rotate() race against blocked waiters', () => {
    // P1 from PR #425 code review: pre-fix, syncIfDirty() inside rotate()
    // resumed FIFO-queued waiters BEFORE rename() — those waiters re-entered
    // ensureOpen() and wrote into the inode that Phase B then renamed to
    // .compacting + unlinked. DATA LOSS. Fix: drain against captured fh,
    // wake waiters AFTER rename. These tests prove the race is fixed.

    test('waiters blocked at maxDirty resume into POST-rotate file, not .compacting', async () => {
      const path = join(dir, 'race.jsonl')
      const log = new AppendLog(path, { maxDirty: 5 })
      // Fill the dirty queue exactly to cap with pre-rotate records.
      for (let i = 0; i < 5; i++) await log.appendNoSync({ pre: i })
      // Queue waiters past the cap — these are BLOCKED inside appendNoSync.
      const waiterPromises: Promise<void>[] = []
      for (let i = 0; i < 10; i++) waiterPromises.push(log.appendNoSync({ post: i }))
      // Settle the queue so the waiters are parked.
      await new Promise((r) => setTimeout(r, 10))
      // Rotate — must NOT lose any waiter write.
      const oldPath = await log.rotate()
      // Wait for all waiters to complete their writes against the post-rotate file.
      await Promise.all(waiterPromises)
      await log.syncIfDirty()

      // .compacting contains only the 5 pre-rotate records (no waiter records).
      const compactingExists = existsSync(oldPath)
      if (compactingExists) {
        const compacting = (await readFile(oldPath, 'utf8')).trim().split('\n').filter(Boolean)
        for (const line of compacting) {
          const rec = JSON.parse(line)
          expect(rec).not.toHaveProperty('post')
          expect(rec).toHaveProperty('pre')
        }
        expect(compacting.length).toBe(5)
      }
      // The post-rotate file at `path` contains all 10 waiter records, no pre-rotate records.
      const fresh = (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean)
      expect(fresh.length).toBe(10)
      for (const line of fresh) {
        const rec = JSON.parse(line)
        expect(rec).not.toHaveProperty('pre')
        expect(rec).toHaveProperty('post')
      }
    })

    test('stress: 5 iterations all preserve waiter writes (flake check)', async () => {
      for (let iter = 0; iter < 5; iter++) {
        const path = join(dir, `race-${iter}.jsonl`)
        const log = new AppendLog(path, { maxDirty: 3 })
        for (let i = 0; i < 3; i++) await log.appendNoSync({ pre: i })
        const waiters: Promise<void>[] = []
        for (let i = 0; i < 8; i++) waiters.push(log.appendNoSync({ post: i, iter }))
        await new Promise((r) => setTimeout(r, 5))
        await log.rotate()
        await Promise.all(waiters)
        await log.syncIfDirty()
        const fresh = (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean)
        expect(fresh.length).toBe(8)
        for (const line of fresh) {
          const rec = JSON.parse(line)
          expect(rec.post).toBeGreaterThanOrEqual(0)
        }
      }
    })
  })
})

describe('Snapshot', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-snap-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('writeAtomic writes .next, fsyncs, renames over target', async () => {
    const snap = new Snapshot(join(dir, 't.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '2026-05-14T00:00:00Z', source_log_line_count: 0, source_log_byte_offset: 0, projection: [{ id: 'x' }] })
    const content = JSON.parse(await readFile(join(dir, 't.snap.json'), 'utf8'))
    expect(content.projection).toEqual([{ id: 'x' }])
    // .next residue removed
    await expect(stat(join(dir, 't.snap.json.next'))).rejects.toThrow()
  })

  test('load returns null when file absent', async () => {
    const snap = new Snapshot(join(dir, 'absent.snap.json'))
    expect(await snap.load()).toBeNull()
  })

  test('load returns parsed projection', async () => {
    const snap = new Snapshot(join(dir, 'l.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '2026-05-14T00:00:00Z', source_log_line_count: 5, source_log_byte_offset: 1024, projection: [] })
    const loaded = await snap.load()
    expect(loaded?.source_log_byte_offset).toBe(1024)
  })

  test('writeAtomic crash residue (.next exists) is cleaned on next writeAtomic', async () => {
    // simulate crash: drop .next manually
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'c.snap.json.next'), 'garbage')
    const snap = new Snapshot(join(dir, 'c.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '...', source_log_line_count: 0, source_log_byte_offset: 0, projection: [] })
    await expect(stat(join(dir, 'c.snap.json.next'))).rejects.toThrow()
  })
})
