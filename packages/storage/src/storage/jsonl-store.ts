// packages/daemon/src/storage/jsonl-store.ts
import { open, readFile, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'
import { chmodPrivateFile, ensurePrivateDir } from '@sanchaymittal/cnk-runtime'

export type AppendLogOptions = {
  /** Max queued appendNoSync calls before back-pressure blocks further appends. */
  maxDirty?: number
}

export class AppendLog {
  private fh: FileHandle | null = null
  private dirty = 0
  private maxDirty: number
  private waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
  /** Total bytes written since last reset — used by Compactor threshold check (no stat syscall). */
  private _bytesWritten = 0
  /** Total lines appended since last reset — used by Compactor line-count threshold. */
  private _lineCount = 0

  constructor(public readonly path: string, opts: AppendLogOptions = {}) {
    this.maxDirty = opts.maxDirty ?? 10000
  }

  get bytesWritten(): number { return this._bytesWritten }
  get lineCount(): number { return this._lineCount }

  /** Reset byte+line counters (called by Compactor after rotation to clear old stats). */
  resetCounters(): void { this._bytesWritten = 0; this._lineCount = 0 }

  private async ensureOpen(): Promise<FileHandle> {
    if (!this.fh) {
      await ensurePrivateDir(dirname(this.path))
      this.fh = await open(this.path, 'a', 0o600)
      await this.fh.chmod(0o600).catch(() => {})
    }
    return this.fh
  }

  async appendNoSync(record: object): Promise<void> {
    while (this.dirty >= this.maxDirty) {
      await new Promise<void>((resolve, reject) => this.waiters.push({ resolve, reject }))
    }
    const fh = await this.ensureOpen()
    const line = JSON.stringify(record) + '\n'
    await fh.write(line)
    this._bytesWritten += Buffer.byteLength(line)
    this._lineCount++
    this.dirty++
  }

  async appendAndSync(record: object): Promise<void> {
    const fh = await this.ensureOpen()
    const line = JSON.stringify(record) + '\n'
    await fh.write(line)
    this._bytesWritten += Buffer.byteLength(line)
    this._lineCount++
    this.dirty++
    await this.syncIfDirty()
  }

  async appendBatchAndSync(records: object[]): Promise<void> {
    const fh = await this.ensureOpen()
    const payload = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    await fh.write(payload)
    this._bytesWritten += Buffer.byteLength(payload)
    this._lineCount += records.length
    this.dirty += records.length
    await this.syncIfDirty()
  }

  async syncIfDirty(): Promise<void> {
    if (this.dirty === 0) return
    try {
      const fh = await this.ensureOpen()
      await fh.datasync()
      this.dirty = 0
      const ws = this.waiters
      this.waiters = []
      for (const w of ws) w.resolve()
    } catch (err) {
      const ws = this.waiters
      this.waiters = []
      const errorObj = err instanceof Error ? err : new Error(String(err))
      for (const w of ws) w.reject(errorObj)
      throw err
    }
  }

  /**
   * Rotate: atomically rename this log to `${path}.compacting`, then ensure any new
   * appends open a fresh file at `path`.
   * Returns the old path so the caller can clean it up after the snapshot is durable.
   *
   * Race safety (two parts):
   *
   *  1. Capture+null `this.fh` BEFORE any await — concurrent callers that hit
   *     `ensureOpen()` after this point see `this.fh === null` and re-open at
   *     `this.path` (which is, post-rename, the fresh log).
   *
   *  2. Drain `this.dirty` against the CAPTURED handle (not via syncIfDirty(),
   *     which would resume waiters too early). Wake the queued waiters ONLY
   *     AFTER `rename(this.path, oldPath)` completes, so any waiter that
   *     immediately calls `ensureOpen()` opens a fresh inode at `this.path`,
   *     not the old inode that's about to be renamed + unlinked.
   *
   * If we instead resumed waiters before the rename, libuv could schedule a
   * waiter's `open(this.path)` before our `rename()` syscall lands — that fh
   * would refer to the same inode that becomes `.compacting`, and the waiter's
   * writes would be lost when Phase B unlinks `.compacting`.
   */
  async rotate(): Promise<string> {
    // Capture+null fh FIRST so callers post-await see this.fh === null.
    const oldFh = this.fh
    this.fh = null
    // Drain dirty buffer against the captured handle WITHOUT resolving waiters.
    if (oldFh && this.dirty > 0) {
      await oldFh.datasync()
      this.dirty = 0
    }
    if (oldFh) await oldFh.close()
    const oldPath = this.path + '.compacting'
    await unlink(oldPath).catch(() => {})
    await rename(this.path, oldPath).catch((err) => {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    })
    // Reset counters so the fresh log starts clean.
    this.resetCounters()
    // NOW wake waiters — `this.path` is empty, ensureOpen() will create fresh.
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w.resolve()
    return oldPath
  }

  async close(): Promise<void> {
    await this.syncIfDirty()
    if (this.fh) { await this.fh.close(); this.fh = null }
  }
}

export interface SnapshotData<T = unknown> {
  v: number
  snapshot_ts: string
  source_log_line_count: number
  source_log_byte_offset: number
  projection: T[]
  /**
   * Optional store-specific extra payload (e.g., SubStore tombstone set).
   * Older snapshots (pre-2026-05-14) lack this field — readers MUST tolerate
   * its absence and fall back to defaults (empty meta).
   */
  meta?: Record<string, unknown>
}

export class Snapshot<T = unknown> {
  constructor(public readonly path: string) {}

  async writeAtomic(data: SnapshotData<T>): Promise<void> {
    const nextPath = this.path + '.next'
    await unlink(nextPath).catch(() => {})
    await ensurePrivateDir(dirname(this.path))
    await writeFile(nextPath, JSON.stringify(data), { mode: 0o600 })
    await chmodPrivateFile(nextPath)
    const fh = await open(nextPath, 'r')
    await fh.datasync()
    await fh.close()
    await rename(nextPath, this.path)
    // best-effort: not all filesystems support parent-dir fsync (e.g., some networked FS).
    // We swallow the error rather than fail the whole snapshot — durability of the file
    // content was already guaranteed by `fh.datasync()` above + atomic rename.
    const dirFh = await open(dirname(this.path), 'r').catch(() => null)
    await dirFh?.datasync().catch(() => {})
    await dirFh?.close().catch(() => {})
  }

  async load(): Promise<SnapshotData<T> | null> {
    // Any error (ENOENT, corrupt JSON, EACCES) → treat as no snapshot.
    // Caller is expected to fall back to full log replay on null.
    try { return JSON.parse(await readFile(this.path, 'utf8')) as SnapshotData<T> }
    catch { return null }
  }

  async clearCrashResidue(): Promise<void> {
    await unlink(this.path + '.next').catch(() => {})
  }
}

// ─────────────────────────────────────────────────────────
// Compactor — Phase A pointer-swap + Phase B background I/O
// ─────────────────────────────────────────────────────────

export interface CompactorThresholds {
  /** Compact when in-memory line count exceeds this. */
  lines: number
  /** Compact when in-memory bytes-written exceeds this. */
  bytes: number
}

/**
 * Compactor uses a log-rotation strategy to avoid data loss during concurrent appends:
 *
 * Phase A (fast, sync-point):
 *   1. Capture the current projection (pointer-swap from caller).
 *   2. Call `log.rotate()` — flush+close old log, atomically rename to `.compacting`,
 *      reset the AppendLog so new writes land on a fresh `subs.jsonl`.
 *   This is the only phase that races with concurrent mutators.
 *
 * Phase B (slow, background I/O, no lock held):
 *   3. Write snapshot atomically (writeFile + fsync + rename).
 *   4. Unlink `.compacting`.
 *
 * Concurrent appends between Phase A and Phase B hit the fresh log and are NOT lost.
 * Boot replay correctly merges snapshot + new log entries.
 */
export class Compactor<T> {
  private compacting = false

  constructor(
    public readonly log: AppendLog,
    public readonly snap: Snapshot<T>,
    public readonly thresholds: CompactorThresholds,
  ) {}

  /**
   * Check thresholds and, if exceeded, perform Phase A (rotate) + Phase B (snapshot + cleanup).
   * Returns true if compaction ran, false if skipped.
   *
   * Caller supplies `getProjection()` — called during Phase A to capture the current in-memory state.
   * Optional `getMeta()` — captures store-specific extra state (e.g., SubStore tombstones) that must
   * survive across compaction. Without it, fields like the tombstone set are lost when Phase B unlinks
   * the rotated log, breaking invariants on next boot.
   */
  async maybeCompact(
    getProjection: () => T[],
    getMeta?: () => Record<string, unknown>,
  ): Promise<boolean> {
    if (this.compacting) return false
    if (this.log.lineCount < this.thresholds.lines && this.log.bytesWritten < this.thresholds.bytes) return false
    this.compacting = true
    try {
      // Phase A — capture projection + meta + line/byte counts BEFORE rotate
      const projection = getProjection()
      const meta = getMeta?.()
      const lineCount = this.log.lineCount
      const byteOffset = this.log.bytesWritten

      // Phase A continued — rotate log (flush, close, rename, reset counters)
      const oldPath = await this.log.rotate()

      // Phase B — background I/O (snapshot write + cleanup); no lock held
      await this.snap.writeAtomic({
        v: 1,
        snapshot_ts: new Date().toISOString(),
        source_log_line_count: lineCount,
        source_log_byte_offset: byteOffset,
        projection,
        ...(meta !== undefined ? { meta } : {}),
      })
      await unlink(oldPath).catch(() => {})
      return true
    } finally {
      this.compacting = false
    }
  }
}
