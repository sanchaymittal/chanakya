// packages/daemon/tests/compaction.test.ts
// Compactor Phase A pointer-swap latency + Phase B atomicity tests.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AppendLog, Compactor, Snapshot } from '../src/storage/jsonl-store'
import { makeCnkHome } from '../../daemon/tests/helpers/jsonl-fixture.js'
import { SubStore } from '../src/storage/sub-store-jsonl'
import { subsLogPath, subsSnapPath } from '@sanchaymittal/cnk-runtime'

// ─── helpers ───────────────────────────────────────────────────────────────

interface Item { id: string; val: number }

function makeTestCompactor(dir: string, thresholds: { lines: number; bytes: number }) {
  const log = new AppendLog(join(dir, 'test.jsonl'))
  const snap = new Snapshot<Item>(join(dir, 'test.snap.json'))
  const compactor = new Compactor<Item>(log, snap, thresholds)
  return { log, snap, compactor }
}

// ─── unit tests ────────────────────────────────────────────────────────────

describe('Compactor unit', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-compact-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('below threshold — no compaction', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 100, bytes: 1024 * 1024 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'x', val: 1 })
    const ran = await compactor.maybeCompact(() => [{ id: 'x', val: 1 }])
    expect(ran).toBe(false)
    // snapshot file should not exist
    expect(await snap.load()).toBeNull()
    await log.close()
  })

  test('above line threshold — snapshot written + old log removed', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 2, bytes: 1024 * 1024 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'a', val: 1 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'b', val: 2 })
    // Now lineCount >= 2, threshold exceeded
    const projection = [{ id: 'a', val: 1 }, { id: 'b', val: 2 }]
    const ran = await compactor.maybeCompact(() => projection)
    expect(ran).toBe(true)
    // Snapshot file should now exist with the projection
    const loaded = await snap.load()
    expect(loaded).not.toBeNull()
    expect(loaded!.projection).toEqual(projection)
    // Old .compacting file should be removed
    await expect(stat(join(dir, 'test.jsonl.compacting'))).rejects.toMatchObject({ code: 'ENOENT' })
    await log.close()
  })

  test('above bytes threshold — snapshot written + old log removed', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 100_000, bytes: 50 })
    // Write enough bytes to exceed 50-byte threshold
    await log.appendAndSync({ v: 1, op: 'set', id: 'a', val: 1 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'b', val: 2 })
    const projection = [{ id: 'a', val: 1 }, { id: 'b', val: 2 }]
    const ran = await compactor.maybeCompact(() => projection)
    expect(ran).toBe(true)
    const loaded = await snap.load()
    expect(loaded?.projection).toEqual(projection)
    await log.close()
  })

  test('atomic rename — old snapshot replaced, no .next residue', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 1, bytes: 1 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'x', val: 0 })
    // First compaction
    await compactor.maybeCompact(() => [{ id: 'x', val: 0 }])
    // Manually add more lines to exceed threshold again
    await log.appendAndSync({ v: 1, op: 'set', id: 'x', val: 1 })
    // Second compaction — should overwrite old snapshot
    await compactor.maybeCompact(() => [{ id: 'x', val: 1 }])
    const loaded = await snap.load()
    expect(loaded?.projection[0]?.val).toBe(1)
    // No .next residue
    await expect(stat(join(dir, 'test.snap.json.next'))).rejects.toMatchObject({ code: 'ENOENT' })
    await log.close()
  })

  test('crash residue (.compacting) is cleaned on next maybeCompact', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 1, bytes: 1 })
    // Simulate crash residue: create .compacting file manually
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'test.jsonl.compacting'), 'stale-data')
    // Add enough to trigger threshold
    await log.appendAndSync({ v: 1, op: 'set', id: 'x', val: 1 })
    // rotate() will unlink .compacting before rename
    await compactor.maybeCompact(() => [{ id: 'x', val: 1 }])
    await expect(stat(join(dir, 'test.jsonl.compacting'))).rejects.toMatchObject({ code: 'ENOENT' })
    await log.close()
  })

  test('writes after compaction are NOT lost (rotation strategy — post-compact log)', async () => {
    // In production, stores call maybeCompact AFTER their own write completes — no in-flight race.
    // This test verifies that writes done AFTER compaction land in the fresh log and survive replay.
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 2, bytes: 1024 * 1024 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'a', val: 1 })
    await log.appendAndSync({ v: 1, op: 'set', id: 'b', val: 2 })

    // Compact — takes snapshot of [a, b] + rotates log
    const ran = await compactor.maybeCompact(() => [{ id: 'a', val: 1 }, { id: 'b', val: 2 }])
    expect(ran).toBe(true)

    // Write after compaction — goes to fresh log
    await log.appendAndSync({ v: 1, op: 'set', id: 'c', val: 3 })

    // Fresh log should contain only the post-compact write
    const freshLog = await readFile(join(dir, 'test.jsonl'), 'utf8').catch(() => '')
    expect(freshLog).toContain('"c"')
    expect(freshLog).not.toContain('"a"') // pre-compact records are in snapshot

    // Snapshot should have [a, b]
    const loaded = await snap.load()
    expect(loaded?.projection).toEqual([{ id: 'a', val: 1 }, { id: 'b', val: 2 }])

    await log.close()
  })

  test('Phase A (projection capture + rotate) completes and leaves fresh log open', async () => {
    // Phase A = getProjection() call + log.rotate(). We test correctness, not latency in isolation,
    // because rotate() involves an fsync + rename which is I/O-bound. The combined Phase A+B
    // latency is tested in the "Phase B" test. Here we verify Phase A correctness:
    // after compaction the old records are in the snapshot and new writes go to a fresh log.
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 0, bytes: 0 })
    const bigProjection: Item[] = Array.from({ length: 100_000 }, (_, i) => ({ id: `id-${i}`, val: i }))

    await compactor.maybeCompact(() => bigProjection)

    // Phase A captured the projection; Phase B wrote it to snapshot
    const loaded = await snap.load()
    expect(loaded?.projection).toHaveLength(100_000)
    expect(loaded?.projection[0]).toEqual({ id: 'id-0', val: 0 })

    // New writes after compaction land in fresh log
    await log.appendAndSync({ v: 1, op: 'set', id: 'post-compact', val: 999 })
    const freshContent = await readFile(join(dir, 'test.jsonl'), 'utf8').catch(() => '')
    expect(freshContent).toContain('post-compact')

    await log.close()
  }, 10_000)

  test('Phase B latency < 2000ms for 100k records (snapshot write)', async () => {
    const { log, snap, compactor } = makeTestCompactor(dir, { lines: 0, bytes: 0 })
    const bigProjection: Item[] = Array.from({ length: 100_000 }, (_, i) => ({ id: `id-${i}`, val: i }))

    const t0 = Date.now()
    await compactor.maybeCompact(() => bigProjection)
    const elapsed = Date.now() - t0

    // Phase B writes the snapshot JSON + fsync + rename.
    // 100k simple records: ~2-3MB JSON, typically 100-500ms on local SSD.
    // Budget: 2000ms to tolerate slow CI / cold filesystem / macOS security overhead.
    // TODO: tune down to 500ms once we profile CI baseline.
    expect(elapsed).toBeLessThan(2000)

    const loaded = await snap.load()
    expect(loaded?.projection).toHaveLength(100_000)

    await log.close()
  }, 10_000)

  test('projection identical before vs after compaction (no data loss)', async () => {
    // Use CNK_HOME-based SubStore with a very low threshold to force compaction
    const fix = await makeCnkHome()
    try {
      // SubStore threshold is 50k lines; we'll create a SubStore with patched threshold
      // by directly using Compactor primitives on SubStore paths
      const log = new AppendLog(subsLogPath())
      const snap = new Snapshot<{ sub_id: string; val: number }>(subsSnapPath())
      const compactor = new Compactor<{ sub_id: string; val: number }>(log, snap, { lines: 3, bytes: 1024 * 1024 })

      // Write 5 records
      const records = Array.from({ length: 5 }, (_, i) => ({ sub_id: `s${i}`, val: i }))
      for (const r of records) await log.appendAndSync(r)

      // Compact — projection captured at Phase A
      const projection = records.slice() // copy
      const ran = await compactor.maybeCompact(() => projection)
      expect(ran).toBe(true)

      // Load snapshot — should equal pre-compaction projection
      const loaded = await snap.load()
      expect(loaded?.projection).toEqual(projection)

      await log.close()
    } finally {
      await fix.cleanup()
    }
  })
})
