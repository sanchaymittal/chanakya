// packages/cnk/src/event-protocol/jsonl-store.ts
import { open, readFile, rename, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'

export type AppendLogOptions = {
  /** Max queued appendNoSync calls before back-pressure blocks further appends. */
  maxDirty?: number
}

export class AppendLog {
  private fh: FileHandle | null = null
  private dirty = 0
  private maxDirty: number
  private waiters: Array<() => void> = []

  constructor(public readonly path: string, opts: AppendLogOptions = {}) {
    this.maxDirty = opts.maxDirty ?? 10000
  }

  private async ensureOpen(): Promise<FileHandle> {
    if (!this.fh) this.fh = await open(this.path, 'a', 0o600)
    return this.fh
  }

  async appendNoSync(record: object): Promise<void> {
    while (this.dirty >= this.maxDirty) {
      await new Promise<void>((r) => this.waiters.push(r))
    }
    const fh = await this.ensureOpen()
    await fh.write(JSON.stringify(record) + '\n')
    this.dirty++
  }

  async appendAndSync(record: object): Promise<void> {
    const fh = await this.ensureOpen()
    await fh.write(JSON.stringify(record) + '\n')
    this.dirty++
    await this.syncIfDirty()
  }

  async appendBatchAndSync(records: object[]): Promise<void> {
    const fh = await this.ensureOpen()
    const payload = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    await fh.write(payload)
    this.dirty += records.length
    await this.syncIfDirty()
  }

  async syncIfDirty(): Promise<void> {
    if (this.dirty === 0) return
    const fh = await this.ensureOpen()
    await fh.datasync()
    this.dirty = 0
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w()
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
}

export class Snapshot<T = unknown> {
  constructor(public readonly path: string) {}

  async writeAtomic(data: SnapshotData<T>): Promise<void> {
    const nextPath = this.path + '.next'
    await unlink(nextPath).catch(() => {})
    await writeFile(nextPath, JSON.stringify(data), { mode: 0o600 })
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
